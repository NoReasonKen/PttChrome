// Row identity (GLOSSARY "Row identity", #357): the facts that tell one
// article row from another in a list whose numbers change. PTT renumbers a
// list as articles are deleted (their .DIR entries move up) and a search
// renumbers its results as articles join them, so a row's number is never
// its identity; it is only a hint where to look (page_route.locate's
// `lastNum`) and the tie-break of display alignment (HeldList.find).
//
// List rows do not show the article code, so a row is identified by its
// author, date and title. The code identifies an article only where it is
// known (a layer's anchor, an article read from its URL line, PTT's Q info
// box); where both sides know it, it decides.
//
// Card identities of the other lists are not row identities: a board card is
// its board name ({ board }), a user card its user ID ({ user }); see
// stack_list_layer.cardIdentity.
import { parseListAuthor, parseListDate, parseListTitle } from './comment_parse';

// The identity of the article a list row shows: { author, date, title, key },
// or null when the row shows no author or title (a deleted article, a row of
// another kind of list). Author and title come lower-cased, as the list
// parsers give them; `key` is author|date|title, the held list's key
// (held_list.js), so it must not change by a single byte.
export function rowIdentity(text) {
  if (typeof text !== 'string') return null;
  const author = parseListAuthor(text);
  const title = parseListTitle(text);
  if (!author || !title) return null;
  const date = parseListDate(text) || '';
  return { author, date, title, key: author + '|' + date + '|' + title };
}

// Whether PTT's row `text` shows the article `want` (a row identity, with
// its article `code` when known): 'same', 'other', or 'unknown' when either
// side has nothing to compare (a deleted row, an unknown wanted row). `code`
// is the article code PTT's row is known to have, if any: when both codes
// are known, the code decides.
export function sameRow(want, text, code = null) {
  if (!want) return 'unknown';
  if (want.code && code) return want.code === code ? 'same' : 'other';
  const got = rowIdentity(text);
  if (!got || !want.author || !want.title) return 'unknown';
  return got.author === want.author && got.date === (want.date || '') && got.title === want.title ? 'same' : 'other';
}
