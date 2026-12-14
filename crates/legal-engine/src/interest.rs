pub fn is_leap_year(year: i32) -> bool {
    (year % 4 == 0 && year % 100 != 0) || (year % 400 == 0)
}

pub fn days_in_month(year: i32, month: u32) -> u32 {
    match month {
        1 | 3 | 5 | 7 | 8 | 10 | 12 => 31,
        4 | 6 | 9 | 11 => 30,
        2 => if is_leap_year(year) { 29 } else { 28 },
        _ => 0,
    }
}

pub fn is_valid_date(year: i32, month: u32, day: u32) -> bool {
    if !(1900..=2100).contains(&year) || !(1..=12).contains(&month) {
        return false;
    }
    day >= 1 && day <= days_in_month(year, month)
}

/// Exact Gregorian serial days (Howard Hinnant algorithm)
pub fn days_from_civil(year: i32, month: u32, day: u32) -> i64 {
    let y = year as i64 - if month <= 2 { 1 } else { 0 };
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = (y - era * 400) as u64;
    let m = month as u64;
    let d = day as u64;
    let doy = (153 * (if m > 2 { m - 3 } else { m + 9 }) + 2) / 5 + d - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146097 + (doe as i64) - 719468
}

/// Exact i128 paise simple interest (rate_bps: 9% = 900, 18% = 1800)
/// Half-up rounding; never mixes agreement rate with court decree rate.
pub fn calc_simple_interest_paise(
    principal_paise: i64,
    rate_bps: i64,
    days: i64,
    day_basis: i64,
) -> i64 {
    if principal_paise <= 0 || rate_bps <= 0 || days <= 0 || day_basis <= 0 {
        return 0;
    }
    let num = (principal_paise as i128) * (rate_bps as i128) * (days as i128);
    let den = 10_000i128 * (day_basis as i128);
    ((num + (den / 2)) / den) as i64
}

/// Days between two valid dates (0 if end <= start)
pub fn days_between(y1: i32, m1: u32, d1: u32, y2: i32, m2: u32, d2: u32) -> i64 {
    if !is_valid_date(y1, m1, d1) || !is_valid_date(y2, m2, d2) {
        return -1;
    }
    let diff = days_from_civil(y2, m2, d2) - days_from_civil(y1, m1, d1);
    if diff < 0 { 0 } else { diff }
}

/// CPC Section 34 strict 3-stage calculation (Pre-suit, Pendente lite, Post-decree)
pub fn calc_cpc34_stages_paise(
    agreement_principal: i64,
    agreement_rate_bps: i64,
    presuit_days: i64,
    adjudged_principal: i64,
    pendente_rate_bps: i64,
    pendente_days: i64,
    post_decree_rate_bps: i64,
    post_decree_days: i64,
    day_basis: i64,
) -> (i64, i64, i64) {
    let pre = calc_simple_interest_paise(agreement_principal, agreement_rate_bps, presuit_days, day_basis);
    let pend = calc_simple_interest_paise(adjudged_principal, pendente_rate_bps, pendente_days, day_basis);
    let post = calc_simple_interest_paise(adjudged_principal, post_decree_rate_bps, post_decree_days, day_basis);
    (pre, pend, post)
}
