//! `GET /api/pc-health/disk/win-tasks` (K80): the cards of Windows' own cleaning tools, as `winTaskCards` of
//! packages/core/src/disk-win-tasks.ts lists them (the fixed list `WIN_TASKS` without its scripts) and the route in
//! packages/core/src/routes/disk-manager.ts adds `available`. Static; running a task stays in the app. Change both
//! sides together. `available` is whether this program was built for Windows, as the app asks its own platform.

use crate::api::{Json, Response};

use super::Route;

pub(super) static ROUTES: &[Route] = &[Route { method: "GET", pattern: "/api/pc-health/disk/win-tasks", handle: |_, _| Response::ok(&answer(cfg!(windows))) }];

/// One card: id, risk, he, en, riskHe, riskEn, then `undo` when the task has one.
struct Card {
    id: &'static str,
    he: &'static str,
    en: &'static str,
    risk_he: &'static str,
    risk_en: &'static str,
    undo: Option<(&'static str, &'static str)>,
}

const CARDS: &[Card] = &[
    Card {
        id: "disk-cleanup",
        he: "ניקוי הדיסק של Windows (cleanmgr): קבצים זמניים, תמונות ממוזערות, דוחות שגיאה, קבצי אופטימיזציית מסירה, ניקוי עדכונים",
        en: "Windows Disk Cleanup (cleanmgr): temporary files, thumbnails, error reports, delivery optimization files, update cleanup",
        risk_he: "בטוח יחסית: Windows יוצר את הקבצים האלה מחדש. עלול להימשך כמה דקות. לא נוגע בסל המיחזור וב-Windows.old",
        risk_en: "Fairly safe: Windows makes these files again. It can take a few minutes. It does not touch the Recycle Bin or Windows.old",
        undo: None,
    },
    Card {
        id: "component-cleanup",
        he: "ניקוי מאגר הרכיבים של Windows (DISM /StartComponentCleanup): מסיר גרסאות ישנות של רכיבי מערכת שעודכנו",
        en: "Windows component store cleanup (DISM /StartComponentCleanup): removes old versions of updated system components",
        risk_he: "הכלי הרשמי של Microsoft ולכן בטוח, אבל ארוך (דקות עד עשרות דקות) ואחריו אי אפשר להסיר עדכונים ישנים. בלי ResetBase",
        risk_en: "Microsoft's own tool, so safe, but long (minutes to tens of minutes), and afterwards old updates cannot be uninstalled. No ResetBase",
        undo: None,
    },
    Card {
        id: "windows-old",
        he: "הסרת Windows.old (Windows הקודם) דרך ניקוי הדיסק של Windows",
        en: "Remove Windows.old (the previous Windows) through Windows Disk Cleanup",
        risk_he: "אין דרך חזרה: אחרי ההסרה אי אפשר לחזור לגרסת Windows הקודמת, וקבצים שנשארו שם יימחקו. בדוק שהכול במקומו לפני כן",
        risk_en: "No way back: afterwards you cannot return to the previous Windows, and files left in it are deleted. Check everything is in place first",
        undo: None,
    },
    Card {
        id: "hibernate-off",
        he: "כיבוי שינה עמוקה (powercfg /h off): משחרר את hiberfil.sys (בערך 40% מהזיכרון)",
        en: "Turn hibernation off (powercfg /h off): frees hiberfil.sys (about 40% of the memory)",
        risk_he: "ללא שינה עמוקה וללא 'הפעלה מהירה' של Windows (עלול להאט מעט את האתחול). אפשר להחזיר בכל עת",
        risk_en: "No hibernation and no Windows 'Fast Startup' (boot may be slightly slower). Can be turned back on at any time",
        undo: Some(("להחזרה: powercfg /h on כמנהל", "To undo: powercfg /h on as administrator")),
    },
];

fn answer(available: bool) -> Json {
    let tasks = CARDS
        .iter()
        .map(|c| {
            let mut fields = vec![
                ("id".to_string(), Json::text(c.id)),
                ("risk".into(), Json::text("check")),
                ("he".into(), Json::text(c.he)),
                ("en".into(), Json::text(c.en)),
                ("riskHe".into(), Json::text(c.risk_he)),
                ("riskEn".into(), Json::text(c.risk_en)),
            ];
            if let Some((he, en)) = c.undo {
                fields.push(("undo".into(), Json::Obj(vec![("he".into(), Json::text(he)), ("en".into(), Json::text(en))])));
            }
            Json::Obj(fields)
        })
        .collect();
    Json::Obj(vec![("available".into(), Json::Bool(available)), ("tasks".into(), Json::Arr(tasks))])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn four_cards_in_the_apps_order_and_key_order() {
        let text = answer(false).write();
        assert!(text.starts_with("{\"available\":false,\"tasks\":[{\"id\":\"disk-cleanup\",\"risk\":\"check\",\"he\":\""));
        let ids: Vec<usize> = ["disk-cleanup", "component-cleanup", "windows-old", "hibernate-off"].iter().map(|id| text.find(id).unwrap()).collect();
        assert!(ids.windows(2).all(|w| w[0] < w[1]));
        assert!(text.ends_with("\"undo\":{\"he\":\"להחזרה: powercfg /h on כמנהל\",\"en\":\"To undo: powercfg /h on as administrator\"}}]}"));
        assert_eq!(text.matches("\"undo\"").count(), 1);
        assert!(answer(true).write().starts_with("{\"available\":true,"));
    }
}
