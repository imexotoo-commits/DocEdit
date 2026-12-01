import { describe, expect, it } from 'vitest';
import { commitState, redo, undo, type DocState, type Editor } from '../src/renderer/model.js';

const state = (v: string): DocState => ({ pages: [], edits: [{ id: 'f', type: 'fill', values: { a: v } }], outline: null });
const start = (): Editor => ({ recoveryId: 'r', sources: [], path: null, title: 't', history: { past: [], present: state(''), future: [] }, saved: state('') });
const value = (e: Editor) => (e.history.present.edits[0] as { values: { a: string } }).values.a;

describe('typing in a form field is one undo step', () => {
  it('merges the keystrokes of one sitting', () => {
    let ed = start();
    for (const v of ['M', 'Ma', 'Mai', 'Main']) ed = commitState(ed, state(v), 'field:a:1');
    expect(value(ed)).toBe('Main');
    expect(ed.history.past).toHaveLength(1);
    expect(value(undo(ed))).toBe('');
    expect(value(redo(undo(ed)))).toBe('Main');
  });

  it('starts a new step for a new sitting, another field, or any other change', () => {
    let ed = commitState(start(), state('1'), 'field:a:1');
    ed = commitState(ed, state('12'), 'field:a:2');
    ed = commitState(ed, state('123')); // an ordinary change
    ed = commitState(ed, state('1234'), 'field:a:2'); // the same key again, after something else
    expect(ed.history.past).toHaveLength(4);
    expect(value(undo(ed))).toBe('123');
  });

  it('does not merge into a state reached by undo or redo', () => {
    let ed = commitState(start(), state('a'), 'k');
    ed = redo(undo(ed));
    ed = commitState(ed, state('ab'), 'k');
    expect(value(undo(ed))).toBe('a');
  });
});
