use crate::interest::{days_from_civil, is_valid_date};

pub const VAL_OK: i32 = 0;
pub const VAL_ERR_INVALID_DATE: i32 = 1;
pub const VAL_ERR_CHRONOLOGY: i32 = 2;
pub const VAL_ERR_AMOUNT_OUT_OF_BOUNDS: i32 = 3;
pub const VAL_ERR_RATE_OUT_OF_BOUNDS: i32 = 4;

/// Validates date chronology: start <= end
pub fn validate_date_order(y1: i32, m1: u32, d1: u32, y2: i32, m2: u32, d2: u32) -> i32 {
    if !is_valid_date(y1, m1, d1) || !is_valid_date(y2, m2, d2) {
        return VAL_ERR_INVALID_DATE;
    }
    if days_from_civil(y2, m2, d2) < days_from_civil(y1, m1, d1) {
        return VAL_ERR_CHRONOLOGY;
    }
    VAL_OK
}

/// Validates monetary paise (0..=1_000_000_000_000 paise = Rs 1000 Cr) & rate_bps (0..=10_000 = 100%)
pub fn validate_financial_bounds(amount_paise: i64, rate_bps: i64) -> i32 {
    if amount_paise < 0 || amount_paise > 1_000_000_000_000 {
        return VAL_ERR_AMOUNT_OUT_OF_BOUNDS;
    }
    if rate_bps < 0 || rate_bps > 10_000 {
        return VAL_ERR_RATE_OUT_OF_BOUNDS;
    }
    VAL_OK
}
