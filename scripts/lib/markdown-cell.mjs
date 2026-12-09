// One table cell of a generated Markdown table. A backslash is escaped first, so a cell holding "\|"
// cannot leave a live column separator (CodeQL js/incomplete-sanitization, alert 469). A module of its own so
// the generator and its test share one function without the test running the generator.
export function cell(text) {
	return String(text).replace(/\\/g, "\\\\").replace(/\|/g, "\\|");
}
