import { dayLabel, dayOf, splitArchived } from "../chat-archive";
import { getLocale, he$ } from "../i18n";
import { toast, useLibrary } from "../library";
import { EmptyState } from "../ui/StateViews";
import { deleteChatForever, setArchived } from "../chat-actions";
import "./ArchivedPage.page.css";

export { deleteChatForever, setArchived } from "../chat-actions";

const L = (he: string, en: string) => (getLocale() === "he" ? he$(he) : en);

/** The Archived chats page (#/archived): each archived chat with Open, Restore and Delete for good. */
export function ArchivedPage() {
  const { conversations } = useLibrary();
  const { archived } = splitArchived(conversations);
  const he = getLocale() === "he";
  const now = new Date();
  return (
    <div className="page archived-page">
      <h1>{L("צ'אטים בארכיון", "Archived chats")}</h1>
      <p className="muted small">{L("צ'אט בארכיון יוצא מהרשימות ונשמר כמו שהוא. אפשר להחזיר אותו בכל זמן.", "An archived chat leaves the lists and is kept as it is. You can bring it back any time.")}</p>
      {archived.length === 0 && <EmptyState icon="box" text={L("אין צ'אטים בארכיון.", "No archived chats.")} />}
      <ul className="archived-list">
        {archived.map((c) => (
          <li key={c.id} className="card archived-row">
            <a href={`#/c/${c.id}`} className="archived-title" dir="auto">
              <span aria-hidden="true">{c.kind === "code" ? "</> " : "• "}</span>{c.title || L("צ'אט בלי שם", "Untitled chat")}
            </a>
            <span className="muted small">{dayLabel(dayOf(c.updatedAt) ?? "", now, he)}</span>
            <span className="archived-actions">
              <button type="button" onClick={() => void setArchived(c.id, false).catch((e: Error) => toast(e.message))}>{L("להחזיר", "Restore")}</button>
              <button type="button" className="danger" onClick={() => void deleteChatForever(c)}>{L("מחיקה לצמיתות", "Delete for good")}</button>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}
