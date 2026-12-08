pub const TEXT_LIMIT: usize = 100_000;

#[cfg(test)]
use tsunagiai_core::is_hidden_char;
pub use tsunagiai_core::without_hidden;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_those_characters_go_and_the_line_break_and_tab_stay() {
        for gone in [
            '\u{0}',
            '\u{1}',
            '\r',
            '\u{7f}',
            '\u{200b}',
            '\u{200c}',
            '\u{200d}',
            '\u{2060}',
            '\u{feff}',
            '\u{202a}',
            '\u{202e}',
            '\u{2066}',
            '\u{2069}',
            '\u{e0000}',
            '\u{e007f}',
        ] {
            assert!(is_hidden_char(gone), "{gone:?}");
        }
        for kept in [
            '\n',
            '\t',
            ' ',
            'あ',
            '\u{200e}',
            '\u{a0}',
            '\u{e0080}',
            '\u{2061}',
        ] {
            assert!(!is_hidden_char(kept), "{kept:?}");
        }
        assert_eq!(
            without_hidden("一行目\n\t二行目\u{200b}\r\n三行目"),
            "一行目\n\t二行目\n三行目"
        );
    }
}
