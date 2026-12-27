/**
 * Use for every on/off setting: one switch with its state in words ("on"/"off", "(default)").
 * It is SwitchRow from Rows.tsx (and its switchStateText), re-exported, not a copy.
 * Old: raw `<input type="checkbox">` settings -> Switch.
 */
import "./base.css";
export { SwitchRow as Switch, switchStateText } from "./Rows";
