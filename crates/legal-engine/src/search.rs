pub fn match_score(haystack: &str, query: &str) -> u32 {
    let q = query.trim().to_lowercase();
    if q.is_empty() {
        return 1;
    }
    let h = haystack.to_lowercase();
    if h == q {
        return 100;
    }
    if h.starts_with(&q) {
        return 80;
    }
    if h.contains(&q) {
        return 60;
    }
    let tokens: Vec<&str> = q.split_whitespace().collect();
    if !tokens.is_empty() && tokens.iter().all(|t| h.contains(t)) {
        return 45;
    }
    0
}
