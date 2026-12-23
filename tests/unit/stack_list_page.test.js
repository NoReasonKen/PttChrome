import { KeptListPage } from '../../src/js/stack_list_page';

// An article list frame as the list layer keeps it: three header rows, the
// entries (bbs.c readdoent columns) and the footer.
const row = text => [...text].map(ch => ({ ch, isLeadByte: false }));
const entry = (num, author, title) =>
  row(`${String(num).padStart(7)} +  11/20 ${author.padEnd(13)}${title.startsWith('Re: ') ? 'R: ' + title.slice(4) : '□ ' + title}`);
const frame = entries => [row('header'), row('keys'), row('columns'), ...entries, row(' 文章選讀 ')];
const BODY = 3;

// The list kept under an article opened from it (#127): the row it shows
// selected is the article read, unless a Back left that article while it
// loaded (#453), which was never read: then the row stays as the reader saw
// it until a refresh.
describe('KeptListPage: the article opened from it', () => {
  const selected = text => row('>' + text.slice(1));
  const kept = () => new KeptListPage({
    lines: frame([entry(1, 'alice', '[Talk] One'), selected(rowText(entry(2, 'bob', '[Talk] Two'))), entry(3, 'carol', '[Talk] Three')]),
    enhance: { listScroll: { bodyStart: BODY } }
  });
  const rowText = line => line.map(c => c.ch).join('');

  test('reads as read: its row is the one read', () => {
    expect(kept().readRows().map(rowText)).toEqual([expect.stringContaining('[Talk] Two')]);
  });

  test('left before it was read: no row reads as read, and the last read is unchanged', () => {
    const page = kept();
    page.notOpened();
    expect(page.readRows()).toEqual([]);
    expect(page.lastReadSubject()).toBe(null);
  });
});
