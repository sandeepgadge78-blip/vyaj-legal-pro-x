use crate::interest::{days_from_civil, days_in_month, is_valid_date};

pub const WD_OK: i32 = 0;
pub const WD_ERR_NON_POSITIVE: i32 = 1;
pub const WD_ERR_EXCEEDS_DEPOSIT: i32 = 2;

pub const DEP_NOT_VERIFIED: i32 = 0;
pub const DEP_PENDING_IN_COURT: i32 = 1;
pub const DEP_PARTIALLY_WITHDRAWN: i32 = 2;
pub const DEP_FULLY_WITHDRAWN: i32 = 3;
pub const DEP_INVALID: i32 = -1;

pub fn validate_withdrawal(deposited_paise: i64, already_withdrawn_paise: i64, new_withdrawal_paise: i64) -> i32 {
    if new_withdrawal_paise <= 0 || deposited_paise <= 0 || already_withdrawn_paise < 0 {
        return WD_ERR_NON_POSITIVE;
    }
    let total = (already_withdrawn_paise as i128) + (new_withdrawal_paise as i128);
    if total > (deposited_paise as i128) {
        return WD_ERR_EXCEEDS_DEPOSIT;
    }
    WD_OK
}

pub fn deposit_status(deposited_paise: i64, withdrawn_paise: i64) -> i32 {
    if deposited_paise <= 0 {
        return DEP_NOT_VERIFIED;
    }
    if withdrawn_paise < 0 || withdrawn_paise > deposited_paise {
        return DEP_INVALID;
    }
    if withdrawn_paise == 0 {
        DEP_PENDING_IN_COURT
    } else if withdrawn_paise < deposited_paise {
        DEP_PARTIALLY_WITHDRAWN
    } else {
        DEP_FULLY_WITHDRAWN
    }
}

/// Legal appropriation order: Costs -> Interest -> Principal -> Excess
pub fn allocate_recovery_paise(
    payment_paise: i64,
    pending_costs: i64,
    pending_interest: i64,
    pending_principal: i64,
) -> [i64; 4] {
    if payment_paise <= 0 {
        return [0, 0, 0, 0];
    }
    let mut rem = payment_paise;
    let to_costs = rem.min(pending_costs.max(0));
    rem -= to_costs;
    let to_interest = rem.min(pending_interest.max(0));
    rem -= to_interest;
    let to_principal = rem.min(pending_principal.max(0));
    rem -= to_principal;
    [to_costs, to_interest, to_principal, rem]
}

/// CPC Section 60(1)(i) advisory: first Rs 1,000 + 2/3 of remainder exempt; 1/3 attachable
pub fn calc_cpc60_attachable_salary_paise(net_salary_paise: i64) -> i64 {
    const EXEMPT_BASE_PAISE: i64 = 100_000; // Rs 1,000.00
    if net_salary_paise <= EXEMPT_BASE_PAISE {
        return 0;
    }
    let excess = (net_salary_paise - EXEMPT_BASE_PAISE) as i128;
    (excess / 3) as i64
}

/// Returns (days_to_12yr_darkhast_expiry, requires_o21_r22_show_cause_1_or_0)
pub fn execution_limitation_status(
    decree_y: i32, decree_m: u32, decree_d: u32,
    asof_y: i32, asof_m: u32, asof_d: u32,
) -> (i64, i32) {
    if !is_valid_date(decree_y, decree_m, decree_d) || !is_valid_date(asof_y, asof_m, asof_d) {
        return (-999_999, 0);
    }
    let exp_y = decree_y + 12;
    let exp_d = decree_d.min(days_in_month(exp_y, decree_m));
    let two_y = decree_y + 2;
    let two_d = decree_d.min(days_in_month(two_y, decree_m));

    let asof_serial = days_from_civil(asof_y, asof_m, asof_d);
    let exp_serial = days_from_civil(exp_y, decree_m, exp_d);
    let two_serial = days_from_civil(two_y, decree_m, two_d);

    let days_left = exp_serial - asof_serial;
    let needs_show_cause = if asof_serial >= two_serial { 1 } else { 0 };
    (days_left, needs_show_cause)
}
