import joplin from 'api';
import { Note, Settings, Summary, SummaryMap, Todo } from './types';

const summary_regex = /<!-- inline-todo-plugin([\s\S]*?)-->/g;

// Filters parsed from a summary note's special comment. A field is undefined
// when the comment does not specify that filter, meaning "no filtering on it".
interface SummaryFilters {
	notebooks?: string[];
	noteTags?: string[];
	tags?: string[];
	// The set of @type values (todo.category) to keep, e.g. ['todo', 'task'].
	category?: string[];
	// The set of todo.completed values to keep. Undefined means "no status filtering".
	completed?: boolean[];
}

function summaryString(notebooks: string): string {
	const summary_string = `\n<!-- inline-todo-plugin${notebooks}-->`;

	return summary_string;
}

export async function createSummaryNote() {
	const par = await joplin.workspace.selectedFolder();
	if (!par) {
		console.error("Cannot create summary note: no folder selected");
		return;
	}
	await joplin.data.post(['notes'], null, {title: 'Todo Summary', parent_id: par.id, body: summaryString(' ')})
			.catch((error) => {
				console.error(error);
				console.warn("Could not create summary note with api in notebook: " + par.id);
			});
}

export function insertNewSummary(old_body: string, summaryBody: string): string {
	// Preserve the content after the hr
	const spl = old_body.split(summary_regex);
	spl[0] = summaryBody;
	// preserve the custom filters
	spl[1] = summaryString(spl[1]);
	return spl.join('');
}

export function filterSummaryCategories(body: string, summary: Summary, settings: Settings): SummaryMap {
	summary_regex.lastIndex = 0;
	const match = summary_regex.exec(body);
	if (match === null) {
		console.error("filterSummaryCategories called on a note with no summary comment");
		console.error(body);
		// This would be a bug if it happens but ¯\_(ツ)_/¯
		return summary.map;
	}

	const filters = parseSummaryComment(match[1], settings);

	const new_summary: SummaryMap = {};
	for (const [id, todos] of Object.entries(summary.map)) {
		const entry = todos.filter(todo => matchesFilters(todo, filters));
		if (entry.length > 0) {
			new_summary[id] = entry;
		}
	}

	return new_summary;
}

// Parses the text inside the special comment into a set of filters.
//
// A single-line comment uses the legacy positional syntax: whitespace-separated
// notebook names, quoted when a name contains spaces. Example:
//   <!-- inline-todo-plugin Work "Special Project" -->
//
// A multi-line comment uses the newer `key: value` syntax, one filter per line.
// Supported keys: status, notebooks, note-tags, tags, category. Example:
//   <!-- inline-todo-plugin
//     status: not-done
//     notebooks: Work,Personal
//     note-tags: journal
//     tags: urgent
//     category: todo,task
//   -->
function parseSummaryComment(comment: string, settings: Settings): SummaryFilters {
	if (!comment.includes('\n')) {
		// Legacy syntax: the whole comment is a list of notebook names
		const notebooks = comment.trim();
		const filters: SummaryFilters = notebooks
			? { notebooks: parseNotebookNames(notebooks) }
			: {};
		return applyStatusDefault(filters, settings);
	}

	const filters: SummaryFilters = {};
	for (const rawLine of comment.split('\n')) {
		const line = rawLine.trim();
		if (!line) { continue; }

		const colon = line.indexOf(':');
		if (colon === -1) {
			console.warn("inline-todo-plugin: ignoring summary comment line without a ':': " + line);
			continue;
		}

		const key = line.slice(0, colon).trim().toLowerCase();
		const value = line.slice(colon + 1).trim();

		switch (key) {
			case 'status': {
				const completed = parseStatus(value);
				if (completed) { filters.completed = completed; }
				break;
			}
			case 'notebooks': {
				const list = splitList(value);
				if (list.length > 0) { filters.notebooks = list; }
				break;
			}
			case 'note-tags': {
				const list = splitList(value);
				if (list.length > 0) { filters.noteTags = list; }
				break;
			}
			case 'tags': {
				const list = splitList(value);
				if (list.length > 0) { filters.tags = list; }
				break;
			}
			case 'category': {
				// Matched against todo.category (the @type marker); a leading "@"
				// is optional, so "todo" and "@todo" are equivalent.
				const list = splitList(value).map(t => t.replace(/^@/, '')).filter(t => t.length > 0);
				if (list.length > 0) { filters.category = list; }
				break;
			}
			default:
				console.warn("inline-todo-plugin: unknown filter in summary comment: " + key);
		}
	}

	return applyStatusDefault(filters, settings);
}

// When the comment does not set a status filter, fall back to the
// "include complete TODO items" setting: off shows only open todos, on shows both.
function applyStatusDefault(filters: SummaryFilters, settings: Settings): SummaryFilters {
	if (filters.completed === undefined) {
		filters.completed = settings.show_complete_todo ? [true, false] : [false];
	}
	return filters;
}

// Parses a status value into the set of todo.completed states to keep.
// Accepts "done", "not-done", or a comma-separated combination of both.
// Returns null when no valid values are present.
function parseStatus(value: string): boolean[] | null {
	const completed: boolean[] = [];
	for (const token of splitList(value)) {
		if (token === 'done') {
			if (!completed.includes(true)) { completed.push(true); }
		}
		else if (token === 'not-done') {
			if (!completed.includes(false)) { completed.push(false); }
		}
		else {
			console.warn("inline-todo-plugin: ignoring unknown status value: " + token);
		}
	}
	return completed.length > 0 ? completed : null;
}

function splitList(value: string): string[] {
	return value.split(',').map(s => s.trim()).filter(s => s.length > 0);
}

function matchesFilters(todo: Todo, filters: SummaryFilters): boolean {
	if (filters.notebooks && !filters.notebooks.includes(todo.parent_title)) { return false; }
	if (filters.noteTags && !filters.noteTags.some(tag => (todo.note_tags || []).includes(tag))) { return false; }
	if (filters.tags && !filters.tags.some(tag => (todo.tags || []).includes(tag))) { return false; }
	if (filters.category && !filters.category.includes(todo.category)) { return false; }
	if (filters.completed && !filters.completed.includes(todo.completed)) { return false; }
	return true;
}

function parseNotebookNames(nbs: string): string[] {
	const parsed = [];
	let acc = '';
	let in_quote = false;
	for (let i = 0; i < nbs.length; i++) {
		const ct = nbs[i];

		if (ct === ' ' && !in_quote) {
			parsed.push(acc);
			acc = '';
		}
		else if (ct === '"') {
			in_quote = !in_quote;
		}
		else {
			acc += ct;
		}
	}

	parsed.push(acc);

	return parsed;
}

export function isSummary(currentNote: Note): boolean {
	return !!currentNote?.body.match(summary_regex);
}
