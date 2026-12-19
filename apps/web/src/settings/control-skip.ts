/**
 * Which Skip controls Settings › Browser and computer safety shows. Skip and its second bucket can only be turned on
 * at the computer (the server answers 403 from the phone), so on the phone each shows only while it is on, to turn
 * it off.
 *
 * @param remote - The page is the phone in remote.
 * @param s - The current settings: Skip allowed, its second bucket, the chat's mode.
 * @returns `allow`: the "Allow Skip" switch; `acts`: the second-bucket switch; `skipMode`: the Skip choice can be
 *   picked; `atComputerNote`: the "only at the computer" line instead of the switch.
 */
export function skipControls(remote: boolean, s: { skipAllowed: boolean; skipActs?: boolean; mode: string }): { allow: boolean; acts: boolean; skipMode: boolean; atComputerNote: boolean } {
  const allow = !remote || s.skipAllowed;
  return {
    allow,
    acts: s.skipAllowed && (!remote || s.skipActs === true),
    skipMode: s.skipAllowed && (!remote || s.mode === "skip"),
    atComputerNote: !allow,
  };
}
