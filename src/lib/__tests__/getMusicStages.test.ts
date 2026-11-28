import { describe, it, expect } from 'vitest';
import { buyStages, type BuyListFacts, type Stage } from '../getMusicStages';

const facts = (over: Partial<BuyListFacts> = {}): BuyListFacts => ({
  checking: false, listed: true, total: 40, ticked: 0, free: 0, inCarts: 0, leftCarts: 0, waiting: 0, ...over,
});
const states = (f: BuyListFacts) => Object.fromEntries(buyStages(f).map(s => [s.stage, s.state])) as Record<Stage, string>;
const note = (f: BuyListFacts, stage: Stage) => buyStages(f).find(s => s.stage === stage)!.note;

describe('buyStages', () => {
  it('always gives the four stages in order', () => {
    expect(buyStages(facts()).map(s => s.stage)).toEqual(['check', 'get', 'download', 'finish']);
  });

  it('locks everything after Check while a check runs', () => {
    expect(states(facts({ checking: true, listed: false }))).toEqual({ check: 'current', get: 'locked', download: 'locked', finish: 'locked' });
    // Adding another playlist to a list on screen checks again.
    expect(states(facts({ checking: true, ticked: 3 }))).toEqual({ check: 'current', get: 'locked', download: 'locked', finish: 'locked' });
  });

  it('is at Get while anything is ticked, free downloads first in the wording', () => {
    expect(states(facts({ ticked: 5 }))).toEqual({ check: 'done', get: 'current', download: 'locked', finish: 'todo' });
    expect(note(facts({ ticked: 5 }), 'get')).toBe('5 ticked to buy');
    expect(note(facts({ ticked: 5, free: 2 }), 'get')).toBe('2 free downloads to get');
    expect(note(facts({ free: 1 }), 'get')).toBe('1 free download to get');
  });

  it('stays at Get, with Download open, when more is ticked after a first add', () => {
    expect(states(facts({ ticked: 2, inCarts: 6 }))).toEqual({ check: 'done', get: 'current', download: 'todo', finish: 'todo' });
  });

  it('moves to Download once the ticks are in the carts', () => {
    const f = facts({ inCarts: 6 });
    expect(states(f)).toEqual({ check: 'done', get: 'done', download: 'current', finish: 'todo' });
    expect(note(f, 'get')).toBe('6 in your carts');
    expect(note(f, 'download')).toBe('Check out, then download');
    expect(note(facts({ inCarts: 6, leftCarts: 4 }), 'download')).toBe('4 left your carts');
  });

  it('moves to File when nothing is left to get or check out and downloads are waiting', () => {
    const f = facts({ waiting: 9 });
    expect(states(f)).toEqual({ check: 'done', get: 'done', download: 'locked', finish: 'current' });
    expect(note(f, 'finish')).toBe('9 waiting to be filed');
    // Something in the carts still comes first.
    expect(states(facts({ waiting: 9, inCarts: 2 })).finish).toBe('todo');
  });

  it('rests at Get with nothing ticked, nothing carted and nothing waiting', () => {
    const f = facts();
    expect(states(f)).toEqual({ check: 'done', get: 'current', download: 'locked', finish: 'todo' });
    expect(note(f, 'get')).toBe('Nothing ticked');
    expect(note(f, 'download')).toBe('After you check out');
    expect(note(f, 'finish')).toBe('Sort new music');
  });

  it('counts in plain words, and shortens the last label for a narrow screen', () => {
    expect(note(facts({ total: 1 }), 'check')).toBe('1 track checked');
    expect(note(facts({ total: 1234 }), 'check')).toBe(`${(1234).toLocaleString()} tracks checked`);
    expect(buyStages(facts())[3].label).toBe('File into your library');
    expect(buyStages(facts(), { shortLabels: true })[3].label).toBe('File');
  });
});
