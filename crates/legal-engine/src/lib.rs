pub mod interest;
pub mod recovery;
pub mod hash;
pub mod validator;
pub mod search;

use std::alloc::{alloc as std_alloc, dealloc as std_dealloc, Layout};

#[no_mangle]
pub extern "C" fn alloc(len: usize) -> *mut u8 {
    if len == 0 {
        return std::ptr::null_mut();
    }
    match Layout::from_size_align(len, 8) {
        Ok(layout) => unsafe { std_alloc(layout) },
        Err(_) => std::ptr::null_mut(),
    }
}

#[no_mangle]
pub extern "C" fn dealloc(ptr: *mut u8, len: usize) {
    if ptr.is_null() || len == 0 {
        return;
    }
    if let Ok(layout) = Layout::from_size_align(len, 8) {
        unsafe { std_dealloc(ptr, layout) }
    }
}

#[no_mangle]
pub extern "C" fn wasm_is_valid_date(year: i32, month: u32, day: u32) -> i32 {
    if interest::is_valid_date(year, month, day) { 1 } else { 0 }
}

#[no_mangle]
pub extern "C" fn wasm_days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    interest::days_from_civil(year, month, day)
}

#[no_mangle]
pub extern "C" fn wasm_days_between(y1: i32, m1: u32, d1: u32, y2: i32, m2: u32, d2: u32) -> i64 {
    interest::days_between(y1, m1, d1, y2, m2, d2)
}

#[no_mangle]
pub extern "C" fn wasm_simple_interest(principal_paise: i64, rate_bps: i64, days: i64, day_basis: i64) -> i64 {
    interest::calc_simple_interest_paise(principal_paise, rate_bps, days, day_basis)
}

#[no_mangle]
pub extern "C" fn wasm_validate_withdrawal(deposited: i64, already_withdrawn: i64, request: i64) -> i32 {
    recovery::validate_withdrawal(deposited, already_withdrawn, request)
}

#[no_mangle]
pub extern "C" fn wasm_deposit_status(deposited: i64, withdrawn: i64) -> i32 {
    recovery::deposit_status(deposited, withdrawn)
}

#[no_mangle]
pub extern "C" fn wasm_cpc60_attachable_salary(net_salary_paise: i64) -> i64 {
    recovery::calc_cpc60_attachable_salary_paise(net_salary_paise)
}

#[no_mangle]
pub extern "C" fn wasm_allocate_recovery(
    payment: i64,
    costs: i64,
    interest: i64,
    principal: i64,
    out_ptr: *mut i64,
) {
    if out_ptr.is_null() {
        return;
    }
    let res = recovery::allocate_recovery_paise(payment, costs, interest, principal);
    unsafe {
        std::ptr::copy_nonoverlapping(res.as_ptr(), out_ptr, 4);
    }
}

#[no_mangle]
pub extern "C" fn wasm_execution_limitation(
    decree_y: i32, decree_m: u32, decree_d: u32,
    asof_y: i32, asof_m: u32, asof_d: u32,
    out_ptr: *mut i64,
) {
    if out_ptr.is_null() {
        return;
    }
    let (days_left, needs_sc) = recovery::execution_limitation_status(
        decree_y, decree_m, decree_d, asof_y, asof_m, asof_d,
    );
    let arr = [days_left, needs_sc as i64];
    unsafe {
        std::ptr::copy_nonoverlapping(arr.as_ptr(), out_ptr, 2);
    }
}

#[no_mangle]
pub extern "C" fn wasm_validate_date_order(y1: i32, m1: u32, d1: u32, y2: i32, m2: u32, d2: u32) -> i32 {
    validator::validate_date_order(y1, m1, d1, y2, m2, d2)
}

#[no_mangle]
pub extern "C" fn wasm_validate_bounds(amount_paise: i64, rate_bps: i64) -> i32 {
    validator::validate_financial_bounds(amount_paise, rate_bps)
}

#[no_mangle]
pub extern "C" fn wasm_sha256(in_ptr: *const u8, in_len: usize, out_ptr: *mut u8) {
    if out_ptr.is_null() {
        return;
    }
    let slice = if in_ptr.is_null() || in_len == 0 {
        &[][..]
    } else {
        unsafe { std::slice::from_raw_parts(in_ptr, in_len) }
    };
    let digest = hash::sha256(slice);
    unsafe {
        std::ptr::copy_nonoverlapping(digest.as_ptr(), out_ptr, 32);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_court_vs_original_interest_strict_separation() {
        // Sample case: Principal Rs 2,80,000 = 28_000_000 paise
        let orig_18 = interest::calc_simple_interest_paise(28_000_000, 1800, 365, 365);
        let court_9 = interest::calc_simple_interest_paise(28_000_000, 900, 365, 365);
        assert_eq!(orig_18, 5_040_000); // Rs 50,400.00
        assert_eq!(court_9, 2_520_000); // Rs 25,200.00
        assert_eq!(interest::days_between(2024, 1, 1, 2025, 1, 1), 366);
        assert_eq!(interest::days_between(2025, 1, 1, 2026, 1, 1), 365);
    }

    #[test]
    fn test_deposit_withdrawal_guards_and_appropriation() {
        // Spec example: Deposited Rs 50,000, Withdrawn Rs 20,000 -> Pending Rs 30,000
        assert_eq!(recovery::validate_withdrawal(5_000_000, 2_000_000, 3_000_000), recovery::WD_OK);
        assert_eq!(recovery::validate_withdrawal(5_000_000, 2_000_000, 3_000_001), recovery::WD_ERR_EXCEEDS_DEPOSIT);
        assert_eq!(recovery::deposit_status(5_000_000, 2_000_000), recovery::DEP_PARTIALLY_WITHDRAWN);
        assert_eq!(recovery::deposit_status(5_000_000, 5_000_000), recovery::DEP_FULLY_WITHDRAWN);
        assert_eq!(recovery::deposit_status(0, 0), recovery::DEP_NOT_VERIFIED);

        let alloc = recovery::allocate_recovery_paise(5_000_000, 500_000, 1_500_000, 28_000_000);
        assert_eq!(alloc, [500_000, 1_500_000, 3_000_000, 0]);
    }

    #[test]
    fn test_cpc60_and_limitation() {
        // Net salary Rs 40,000 -> exempt Rs 1,000 -> 1/3 of Rs 39,000 = Rs 13,000
        assert_eq!(recovery::calc_cpc60_attachable_salary_paise(4_000_000), 1_300_000);
        let (days_left, needs_sc) = recovery::execution_limitation_status(2024, 1, 1, 2026, 2, 1);
        assert!(days_left > 3500);
        assert_eq!(needs_sc, 1);
    }

    #[test]
    fn test_sha256_nist_vectors() {
        assert_eq!(
            hash::to_hex(&hash::sha256(b"")),
            "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"
        );
        assert_eq!(
            hash::to_hex(&hash::sha256(b"abc")),
            "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
        );
    }

    #[test]
    fn test_validator_and_search() {
        assert_eq!(validator::validate_date_order(2024, 5, 1, 2026, 11, 23), validator::VAL_OK);
        assert_eq!(validator::validate_date_order(2026, 11, 23, 2024, 5, 1), validator::VAL_ERR_CHRONOLOGY);
        assert_eq!(search::match_score("Shashikant D. Ghadigaonkar MHCC010145222024", "ghadigaonkar 2024"), 45);
    }
}
