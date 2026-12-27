// Adapted from zeroclaw (MIT/Apache-2.0) — concept from
// crates/zeroclaw-runtime/src/agent/classifier.rs (keyword/pattern matching).

/// Score how strongly `input` matches a set of keywords and patterns.
///
/// Keywords match case-insensitively on word boundaries (so `ui` does not match
/// inside `reconstruir`, nor `git` inside `digital`); patterns match
/// case-sensitively as raw substrings. The return value is the count of distinct
/// hits, so the router can compare two branches and pick the stronger match
/// instead of just "matched / didn't".
pub fn match_score(input: &str, keywords: &[String], patterns: &[String]) -> usize {
    let lower = input.to_lowercase();
    let keyword_hits = keywords
        .iter()
        .filter(|kw| contains_word(&lower, &kw.to_lowercase()))
        .count();
    let pattern_hits = patterns
        .iter()
        .filter(|p| input.contains(p.as_str()))
        .count();
    keyword_hits + pattern_hits
}

/// Whether `needle` occurs in `haystack` bounded by word edges, rather than
/// inside a larger word — so `ui` matches `armá la ui` but not `reconstruir`.
///
/// A boundary is the start/end of the string or a non-alphanumeric char, tested
/// Unicode-aware so accented words (`botón`) and multi-word keywords (`react
/// component`) behave. Both arguments are expected pre-lowercased.
fn contains_word(haystack: &str, needle: &str) -> bool {
    if needle.is_empty() {
        return false;
    }
    let mut start = 0;
    while let Some(offset) = haystack[start..].find(needle) {
        let begin = start + offset;
        let end = begin + needle.len();
        let before_ok = haystack[..begin]
            .chars()
            .next_back()
            .is_none_or(|c| !c.is_alphanumeric());
        let after_ok = haystack[end..]
            .chars()
            .next()
            .is_none_or(|c| !c.is_alphanumeric());
        if before_ok && after_ok {
            return true;
        }
        start = end; // past this occurrence; `end` is a char boundary
    }
    false
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn matches_keywords_case_insensitively() {
        let kw = vec!["clippy".to_string(), "cargo".to_string()];
        assert_eq!(match_score("Corré CLIPPY ahora", &kw, &[]), 1);
        assert_eq!(match_score("cargo clippy", &kw, &[]), 2);
    }

    #[test]
    fn no_hits_scores_zero() {
        let kw = vec!["rust".to_string()];
        assert_eq!(match_score("quiero un guiso", &kw, &[]), 0);
    }

    #[test]
    fn patterns_are_case_sensitive() {
        let pat = vec!["TODO".to_string()];
        assert_eq!(match_score("fix TODO here", &[], &pat), 1);
        assert_eq!(match_score("fix todo here", &[], &pat), 0);
    }

    #[test]
    fn keyword_does_not_match_inside_a_larger_word() {
        // The bug this fixes: substring keywords leaking into unrelated words.
        let kw = vec!["ui".to_string(), "git".to_string(), "react".to_string()];
        assert_eq!(
            match_score("hay que reconstruir lo digital y reactivar", &kw, &[]),
            0
        );
    }

    #[test]
    fn keyword_matches_on_word_boundaries_with_punctuation_and_accents() {
        let kw = vec!["ui".to_string(), "botón".to_string()];
        // `ui` bounded by spaces, `botón` (accented) bounded by space/comma.
        assert_eq!(match_score("armá la ui con un botón, dale", &kw, &[]), 2);
    }

    #[test]
    fn multi_word_keyword_matches_as_a_phrase() {
        let kw = vec!["react component".to_string()];
        assert_eq!(match_score("quiero un react component lindo", &kw, &[]), 1);
        assert_eq!(match_score("react y component sueltos", &kw, &[]), 0);
    }
}
