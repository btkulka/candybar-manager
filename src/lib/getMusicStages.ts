// The four stages a playlist goes through on its way into the library, the
// same on the desktop's Playlists page and on the phone: Check it, Get what's
// missing (free downloads first, then the store carts), Download what was
// bought, then File it into the library. (A Rekordbox playlist's last stage
// is Replace in Rekordbox; renderer/upgrade.ts says where that list is.)
//
// Pure: given what a list knows about itself, where it is. No DOM, so both
// pages draw from one answer and it can be tested.

export type Stage = 'check' | 'get' | 'download' | 'finish';
/** locked: can't be opened yet. todo: can be, but isn't where the list is. */
export type StageState = 'done' | 'current' | 'todo' | 'locked';

export interface RailStage {
  stage: Stage;
  label: string;
  state: StageState;
  /** One short line under the label: "12 ticked to buy", "3 in your carts". */
  note: string;
}

/** What a Find & buy list knows about itself. */
export interface BuyListFacts {
  /** A check is running. */
  checking: boolean;
  /** A checked list is on screen. */
  listed: boolean;
  /** Tracks in the list. */
  total: number;
  /** Ticked full-quality store copies that aren't in a cart yet. */
  ticked: number;
  /** Ticked free downloads still to fetch. */
  free: number;
  /** Tracks this list put in the store carts. */
  inCarts: number;
  /** Of those, how many have left the carts: bought, or taken out. */
  leftCarts: number;
  /** Tracks waiting in the new-downloads folder to be filed. */
  waiting: number;
}

const count = (n: number, word: string) => `${n.toLocaleString()} ${word}${n === 1 ? '' : 's'}`;

/**
 * Where a Find & buy list is. Getting while anything is ticked, then checking
 * out what's in the carts, then filing what has landed in the downloads
 * folder; with none of those, back at Get with nothing ticked.
 * `shortLabels` is for a narrow screen.
 */
export function buyStages(f: BuyListFacts, opts: { shortLabels?: boolean } = {}): RailStage[] {
  const listed = f.listed && !f.checking;
  const at: Stage = f.ticked + f.free > 0 ? 'get' : f.inCarts > 0 ? 'download' : f.waiting > 0 ? 'finish' : 'get';
  return [
    {
      stage: 'check', label: 'Check', state: f.checking ? 'current' : 'done',
      note: f.checking ? 'Checking…' : `${count(f.total, 'track')} checked`,
    },
    {
      stage: 'get', label: 'Get', state: !listed ? 'locked' : at === 'get' ? 'current' : 'done',
      note: f.free > 0 ? `${count(f.free, 'free download')} to get`
        : f.ticked > 0 ? `${f.ticked.toLocaleString()} ticked to buy`
        : f.inCarts > 0 ? `${f.inCarts.toLocaleString()} in your carts` : 'Nothing ticked',
    },
    {
      stage: 'download', label: 'Download', state: !listed || f.inCarts === 0 ? 'locked' : at === 'download' ? 'current' : 'todo',
      note: f.inCarts === 0 ? 'After you check out'
        : f.leftCarts > 0 ? `${f.leftCarts.toLocaleString()} left your carts` : 'Check out, then download',
    },
    {
      stage: 'finish', label: opts.shortLabels ? 'File' : 'File into your library',
      state: !listed ? 'locked' : at === 'finish' ? 'current' : 'todo',
      note: f.waiting > 0 ? `${f.waiting.toLocaleString()} waiting to be filed` : 'Sort new music',
    },
  ];
}
