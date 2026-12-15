import { useId, useState } from "react";
import { getLocale, he$, t } from "./i18n";
import "./connector-directory.css";

const L = (he: string, en: string) => getLocale() === "he" ? he$(he) : en;

const categories = {
  all: ["הכול", "All"],
  work: ["עבודה", "Productivity"],
  development: ["פיתוח", "Development"],
  games: ["פיתוח משחקים", "Game development"],
  utilities: ["כלי עזר", "Utilities"],
  other: ["אחר", "Other"],
} as const;

type Category = keyof typeof categories;

const catalog: Record<string, { category: Category; alias?: string }> = {
  notion: { category: "work", alias: "נושן" },
  linear: { category: "work", alias: "לינאר ליניאר" },
  atlassian: { category: "work", alias: "אטלסיאן ג׳ירה ג'ירה גירה קונפלואנס" },
  github: { category: "development", alias: "גיטהאב גיט האב" },
  vercel: { category: "development", alias: "ורסל ורצל" },
  sentry: { category: "development", alias: "סנטרי" },
  "unity-mcp": { category: "games", alias: "יוניטי" },
  unity: { category: "games", alias: "יוניטי" },
  unreal: { category: "games", alias: "אנריל" },
  filesystem: { category: "utilities", alias: "קבצים" },
  memory: { category: "utilities", alias: "זיכרון" },
};

const suggestedIds = ["notion", "github", "linear"];
const normalize = (value: string) => value.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").trim();

export interface DirectoryConnector {
  id: string;
  preset?: string;
  name: string;
  he: string;
  en: string;
  configured?: boolean;
  open: () => void;
}

type DirectoryState =
  | { status: "loading" }
  | { status: "error"; retry: () => void }
  | { status: "ready"; connectors: DirectoryConnector[] };

function categoryOf(connector: DirectoryConnector): Category {
  return catalog[connector.preset ?? connector.id]?.category ?? "other";
}

function categoryLabel(category: Category) {
  const [he, en] = categories[category];
  return L(he, en);
}

function ConnectorCard({ connector }: { connector: DirectoryConnector }) {
  const title = useId();
  const action = useId();
  return (
    <li className="connector-tile">
      <span className="connector-tile-mark" aria-hidden="true">{Array.from(connector.name)[0]?.toUpperCase()}</span>
      <span className="connector-tile-category">{categoryLabel(categoryOf(connector))}</span>
      <h4 id={title} dir="auto">{connector.name}</h4>
      <p>{L(connector.he, connector.en)}</p>
      <button id={action} type="button" aria-labelledby={`${action} ${title}`} onClick={connector.open}>
        {connector.configured ? L("ניהול", "Manage") : L("הגדרה", "Set up")}
      </button>
    </li>
  );
}

/** Browse the installed and available connectors by name, description, or category in either language.
 * @param props.state - Catalog data, loading state, or a failed load with a retry action.
 */
export function ConnectorDirectory({ state }: { state: DirectoryState }) {
  const heading = useId();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState<Category>("all");
  const terms = normalize(query).split(/\s+/).filter(Boolean);
  const connectors = state.status === "ready" ? state.connectors : [];
  const filters = (Object.keys(categories) as Category[]).filter((key) =>
    key === "all" || key === category || connectors.some((connector) => categoryOf(connector) === key));
  const matches = connectors.filter((connector) => {
    const key = categoryOf(connector);
    if (category !== "all" && key !== category) return false;
    const alias = catalog[connector.preset ?? connector.id]?.alias ?? "";
    const text = normalize([connector.name, connector.id, connector.he, connector.en, alias, ...categories[key]].join(" "));
    return terms.every((term) => text.includes(term));
  });
  const suggested = category === "all" && terms.length === 0
    ? suggestedIds.flatMap((id) => matches.filter((connector) => connector.id === id && !connector.configured))
    : [];
  const results = matches.filter((connector) => !suggested.includes(connector));
  const filtered = category !== "all" || terms.length > 0;

  return (
    <section className="connector-directory" aria-labelledby={heading}>
      <header>
        <h2 id={heading}>{L("גילוי מחברים", "Explore connectors")}</h2>
        <p>{L("חברו שירותים וכלים לשיחות ולסוכנים שלכם.", "Connect apps and tools to your chats and agents.")}</p>
      </header>
      <div className="connector-directory-search">
        <label>
          {L("חיפוש בעברית ובאנגלית", "Search in Hebrew or English")}
          <input type="search" dir="auto" value={query} onChange={(e) => setQuery(e.target.value)}
            placeholder={L("למשל GitHub או פרויקטים", "Try GitHub or projects")} />
        </label>
      </div>
      {state.status === "ready" && (
        <div className="connector-directory-filters" role="group" aria-label={L("קטגוריות מחברים", "Connector categories")}>
          {filters.map((key) => (
            <button key={key} type="button" aria-pressed={category === key} onClick={() => setCategory(key)}>{categoryLabel(key)}</button>
          ))}
        </div>
      )}
      <div aria-busy={state.status === "loading"}>
        {state.status === "loading" && (
          <div className="connector-directory-state" role="status">{L("המחברים נטענים…", "Loading connectors…")}</div>
        )}
        {state.status === "error" && (
          <div className="connector-directory-state">
            <p role="alert">{L("לא ניתן לטעון את המחברים.", "Couldn't load connectors.")}</p>
            <button type="button" onClick={state.retry}>{t("retry")}</button>
          </div>
        )}
        {state.status === "ready" && matches.length === 0 && (
          <div className="connector-directory-state">
            <p role="status">{filtered ? L("לא נמצאו מחברים מתאימים.", "No connectors match these filters.") : L("אין מחברים זמינים כרגע.", "No connectors are available yet.")}</p>
            {filtered && <button type="button" onClick={() => { setQuery(""); setCategory("all"); }}>{L("ניקוי מסננים", "Clear filters")}</button>}
          </div>
        )}
        {suggested.length > 0 && (
          <>
            <h3>{L("מומלצים", "Suggested")}</h3>
            <ul className="connector-directory-rail">{suggested.map((connector) => <ConnectorCard key={connector.id} connector={connector} />)}</ul>
          </>
        )}
        {results.length > 0 && (
          <>
            <h3>{filtered ? L("תוצאות", "Results") : suggested.length ? L("מחברים נוספים", "More connectors") : L("כל המחברים", "All connectors")}</h3>
            <ul className="connector-directory-grid">{results.map((connector) => <ConnectorCard key={connector.id} connector={connector} />)}</ul>
          </>
        )}
      </div>
    </section>
  );
}
