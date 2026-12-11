/**
 * App Memories card (task r-20261206-102): user-managed memories with category filters,
 * explicit add/edit/pin/delete, exclusion rules, token-budget meter, and per-chat pause toggle.
 * Works at 390px (phone) and 1280px (desktop), Hebrew RTL.
 */
import { useCallback, useEffect, useState } from "react";
import { api } from "./api";
import { getLocale } from "./i18n";
import { CardHead } from "./ui/Rows";
import { ErrorRetry, LoadingRows } from "./ui/StateViews";

const L = (he: string, en: string) => (getLocale() === "he" ? he : en);

interface AppMemoryItem {
  id: number;
  category: string;
  text: string;
  pinned: boolean;
  excluded: boolean;
  pausedForChat: string | null;
  tokens: number;
  createdAt: number;
  updatedAt: number;
}

interface AppMemoryStats {
  total: number;
  active: number;
  excluded: number;
  pinned: number;
  totalTokens: number;
  activeTokens: number;
  categories: string[];
}

interface AppMemoriesResponse {
  items: AppMemoryItem[];
  stats: AppMemoryStats;
}

const TOKEN_BUDGET = 4000;

export function AppMemoriesCard() {
  const [data, setData] = useState<AppMemoriesResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const [filterCat, setFilterCat] = useState("");
  const [search, setSearch] = useState("");
  const [newText, setNewText] = useState("");
  const [newCat, setNewCat] = useState("");
  const [editingId, setEditingId] = useState<number | null>(null);
  const [editText, setEditText] = useState("");
  const [editCat, setEditCat] = useState("");

  const load = useCallback(() => {
    const params = new URLSearchParams();
    if (filterCat) params.set("category", filterCat);
    if (search) params.set("search", search);
    void api<AppMemoriesResponse>(`/api/app-memories?${params}`).then(
      (r) => { setData(r); setFailed(false); },
      () => setFailed(true),
    );
  }, [filterCat, search]);

  useEffect(() => { load(); }, [load]);

  const addMemory = () => {
    const t = newText.trim();
    if (!t) return;
    void api("/api/app-memories", { method: "POST", body: JSON.stringify({ text: t, category: newCat.trim() || undefined }) }).then(() => {
      setNewText(""); setNewCat(""); load();
    });
  };

  const startEdit = (item: AppMemoryItem) => {
    setEditingId(item.id); setEditText(item.text); setEditCat(item.category);
  };

  const saveEdit = (id: number) => {
    void api(`/api/app-memories/${id}`, { method: "PUT", body: JSON.stringify({ text: editText, category: editCat }) }).then(() => {
      setEditingId(null); load();
    });
  };

  const togglePin = (id: number, pinned: boolean) => {
    void api(`/api/app-memories/${id}/pin`, { method: "PUT", body: JSON.stringify({ pinned: !pinned }) }).then(load);
  };

  const toggleExclude = (id: number, excluded: boolean) => {
    void api(`/api/app-memories/${id}/exclude`, { method: "PUT", body: JSON.stringify({ excluded: !excluded }) }).then(load);
  };

  const deleteMemory = (id: number) => {
    void api(`/api/app-memories/${id}`, { method: "DELETE" }).then(load);
  };

  const budgetPct = data ? Math.min(100, Math.round((data.stats.activeTokens / TOKEN_BUDGET) * 100)) : 0;
  const budgetColor = budgetPct > 90 ? "#d32f2f" : budgetPct > 70 ? "#f57c00" : "#388e3c";

  if (failed && !data) return <ErrorRetry what={L("לא הצלחנו לטעון זיכרונות.", "Could not load memories.")} onRetry={load} />;
  if (!data) return <LoadingRows what={L("זיכרונות", "memories")} />;

  return (
    <div className="card app-memories-card" dir={getLocale() === "he" ? "rtl" : "ltr"}>
      <CardHead icon="brain" level={3} title={L("זיכרונות אפליקציה", "App Memories")} />

      {/* Token budget meter */}
      <div className="app-mem-budget">
        <div className="app-mem-budget-label">
          <span>{L("תקציב טוקנים", "Token budget")}</span>
          <bdi dir="ltr">{data.stats.activeTokens} / {TOKEN_BUDGET}</bdi>
        </div>
        <div className="app-mem-budget-bar" role="progressbar" aria-valuenow={budgetPct} aria-valuemin={0} aria-valuemax={100}>
          <div className="app-mem-budget-fill" style={{ width: `${budgetPct}%`, backgroundColor: budgetColor }} />
        </div>
        <div className="app-mem-budget-stats small muted">
          {L(`${data.stats.active} פעילים · ${data.stats.excluded} מוחרגים · ${data.stats.pinned} נעוצים`, `${data.stats.active} active · ${data.stats.excluded} excluded · ${data.stats.pinned} pinned`)}
        </div>
      </div>

      {/* Filters */}
      <div className="app-mem-filters">
        <select value={filterCat} onChange={(e) => setFilterCat(e.target.value)} aria-label={L("סינון קטגוריה", "Filter category")}>
          <option value="">{L("כל הקטגוריות", "All categories")}</option>
          {data.stats.categories.map((c) => <option key={c} value={c}>{c}</option>)}
        </select>
        <input type="search" placeholder={L("חיפוש…", "Search…")} value={search} onChange={(e) => setSearch(e.target.value)} />
      </div>

      {/* Add new */}
      <div className="app-mem-add">
        <input type="text" placeholder={L("קטגוריה (אופציונלי)", "Category (optional)")} value={newCat} onChange={(e) => setNewCat(e.target.value)} style={{ maxWidth: 140 }} />
        <input type="text" placeholder={L("זיכרון חדש…", "New memory…")} value={newText} onChange={(e) => setNewText(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") addMemory(); }} />
        <button type="button" className="primary" onClick={addMemory} disabled={!newText.trim()}>{L("הוסף", "Add")}</button>
      </div>

      {/* List */}
      <ul className="app-mem-list stack" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {data.items.length === 0 && <li className="small muted" style={{ padding: "8px 0" }}>{L("אין זיכרונות.", "No memories.")}</li>}
        {data.items.map((item) => (
          <li key={item.id} className={`app-mem-item${item.pinned ? " pinned" : ""}${item.excluded ? " excluded" : ""}`}>
            {editingId === item.id ? (
              <div className="app-mem-edit">
                <input type="text" value={editCat} onChange={(e) => setEditCat(e.target.value)} style={{ maxWidth: 120 }} />
                <textarea rows={2} value={editText} onChange={(e) => setEditText(e.target.value)} />
                <div className="app-mem-edit-actions">
                  <button type="button" className="primary" onClick={() => saveEdit(item.id)}>{L("שמור", "Save")}</button>
                  <button type="button" onClick={() => setEditingId(null)}>{L("ביטול", "Cancel")}</button>
                </div>
              </div>
            ) : (
              <>
                <div className="app-mem-header">
                  <span className="app-mem-cat">{item.category}</span>
                  <bdi dir="ltr" className="app-mem-tokens small muted">{item.tokens}t</bdi>
                </div>
                <p className="app-mem-text">{item.text}</p>
                <div className="app-mem-actions">
                  <button type="button" title={L("ערוך", "Edit")} onClick={() => startEdit(item)}>✏️</button>
                  <button type="button" title={item.pinned ? L("בטל נעיצה", "Unpin") : L("נעץ", "Pin")} onClick={() => togglePin(item.id, item.pinned)}>{item.pinned ? "📌" : "📍"}</button>
                  <button type="button" title={item.excluded ? L("בטל החרגה", "Include") : L("החרג", "Exclude")} onClick={() => toggleExclude(item.id, item.excluded)}>{item.excluded ? "🚫" : "⊘"}</button>
                  <button type="button" title={L("מחק", "Delete")} onClick={() => deleteMemory(item.id)}>🗑️</button>
                </div>
              </>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}