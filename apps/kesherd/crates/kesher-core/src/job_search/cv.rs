use super::is_invisible;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Clone, Copy, Debug, Eq, Ord, PartialEq, PartialOrd)]
pub enum SectionKind {
    Contact,
    Summary,
    Experience,
    Projects,
    Education,
    Certifications,
    Skills,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum CvLanguage {
    English,
    Hebrew,
}

/// A user-approved, self-contained line from the career vault. The caller loads
/// these independently of the tailoring draft and owns the approval decision.
pub struct ApprovedFact<'a> {
    pub id: &'a str,
    pub section: SectionKind,
    pub text: &'a str,
}

pub struct DraftClaim<'a> {
    pub fact_id: &'a str,
    pub text: &'a str,
}

pub struct DraftSection<'a> {
    pub kind: SectionKind,
    pub claims: &'a [DraftClaim<'a>],
}

#[derive(Debug, Eq, PartialEq)]
pub enum CvError {
    InvalidFactId,
    DuplicateFactId,
    MissingContact,
    MissingQualifications,
    SectionOrder(SectionKind),
    EmptySection(SectionKind),
    UnverifiedClaim { section: SectionKind, claim: usize },
    RepeatedClaim { section: SectionKind, claim: usize },
    InvalidClaimLine { section: SectionKind, claim: usize },
}

/// Verify every line against an independently approved fact for its section, then
/// return a single-column CV with fixed headings. Claims use exact approved wording.
/// A failed draft produces no CV text.
pub fn render_cv(
    language: CvLanguage,
    approved: &[ApprovedFact<'_>],
    draft: &[DraftSection<'_>],
) -> Result<String, CvError> {
    if draft.first().map(|section| section.kind) != Some(SectionKind::Contact) {
        return Err(CvError::MissingContact);
    }
    if !draft.iter().any(|section| section.kind > SectionKind::Summary) {
        return Err(CvError::MissingQualifications);
    }

    let mut facts = BTreeMap::new();
    for fact in approved {
        if fact.id.trim().is_empty() {
            return Err(CvError::InvalidFactId);
        }
        if facts.insert(fact.id, fact).is_some() {
            return Err(CvError::DuplicateFactId);
        }
    }

    let mut previous = None;
    let mut used = BTreeSet::new();
    let mut cv = String::new();
    for section in draft {
        let kind = section.kind;
        if previous.is_some_and(|previous| previous >= kind) {
            return Err(CvError::SectionOrder(kind));
        }
        if section.claims.is_empty() {
            return Err(CvError::EmptySection(kind));
        }
        previous = Some(kind);
        if kind != SectionKind::Contact {
            cv.push('\n');
            cv.push_str(heading(language, kind));
            cv.push('\n');
        }
        for (index, claim) in section.claims.iter().enumerate() {
            let Some(fact) = facts.get(claim.fact_id).filter(|fact| {
                fact.section == kind && fact.text == claim.text
            }) else {
                return Err(CvError::UnverifiedClaim { section: kind, claim: index });
            };
            if !used.insert(fact.id) {
                return Err(CvError::RepeatedClaim { section: kind, claim: index });
            }
            if !single_column_line(fact.text) {
                return Err(CvError::InvalidClaimLine { section: kind, claim: index });
            }
            if kind > SectionKind::Summary {
                cv.push_str("- ");
            }
            cv.push_str(fact.text);
            cv.push('\n');
        }
    }
    Ok(cv)
}

fn single_column_line(text: &str) -> bool {
    !text.is_empty() && text.trim() == text && !text.contains("  ")
        && !text.starts_with(['#', '*', '`', '[', '•']) && !text.starts_with("- ")
        && !text.chars().any(|character| {
            is_invisible(character) || character.is_control()
                || (character.is_whitespace() && character != ' ')
                || matches!(character, '|' | '<' | '>' | '•' | '`')
        })
}

fn heading(language: CvLanguage, kind: SectionKind) -> &'static str {
    let (english, hebrew) = match kind {
        SectionKind::Contact => ("", ""),
        SectionKind::Summary => ("Professional Summary", "תקציר מקצועי"),
        SectionKind::Experience => ("Work Experience", "ניסיון תעסוקתי"),
        SectionKind::Projects => ("Projects", "פרויקטים"),
        SectionKind::Education => ("Education", "השכלה"),
        SectionKind::Certifications => ("Certifications", "הסמכות"),
        SectionKind::Skills => ("Skills", "מיומנויות"),
    };
    match language {
        CvLanguage::English => english,
        CvLanguage::Hebrew => hebrew,
    }
}
