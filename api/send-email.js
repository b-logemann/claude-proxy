// api/send-email.js - structured input only. The client sends DATA; this file
// builds the HTML.
//
// Why this was rewritten rather than patched (first rewrite):
//
// The previous version interpolated chosenItineraryHTML, reservationsHTML and
// budgetHTML straight into the email body and into the .doc/.xls attachments.
// safe() was String(), which does not escape. AwayEdit.tsx calling esc() on
// its model fields before POSTing is no protection at all against someone
// POSTing directly. Combined with an unvalidated `to`, that made this endpoint
// able to send arbitrary HTML, from your verified domain, to any address - a
// phishing kit wearing your brand.
//
// Filtering HTML is a losing game. Not accepting it is not. Everything below
// is escaped on the way out, every URL is scheme-checked, and every array is
// length-capped, so a hostile payload can at worst produce an ugly email to
// its own sender.
//
// ------------------------------------------------------------------
// SECOND REVISION - a short covering note plus three attachments.
//
// (An intermediate version put everything inline with no attachments; that
// was reverted because a 21-day itinerary rendered inline exceeded Gmail's
// 102KB clip threshold and was silently truncated mid-plan. The body is now
// ~6KB regardless of trip length.)
//
// It used to send three: an itinerary .doc, a planning .doc, and a budget
// .xls. Every one of them duplicated a section that was already in the email
// body, so a recipient received the same trip four times in four formats. They
// were also HTML wearing Office extensions, which phones open badly or not at
// all.
//
// They are gone. What is left is a single well-ordered document that reads on
// a phone, forwards cleanly, and prints to a decent PDF from any mail client -
// which is the only "attachment" anyone actually wanted.
//
// Section order now matches how the thing is used, not how it was built:
//   the number -> what to book -> the plan -> the full cost table
// Money first because it is the question anyone forwarded this asks first, and
// it used to be buried at the bottom under a table they had to read to answer
// it. Bookings above the itinerary because they are the only time-sensitive
// part. The day-by-day below both, because they already read it on the site.
//
// Itinerary slots and booking rows now accept an optional `address`, rendered
// as a maps link. That is what keeps this useful AFTER everything is booked -
// the point at which every booking link above it has been spent. Omitted
// silently when the Places lookup had none; a wrong address is worse than no
// address.
// ------------------------------------------------------------------

import { withGuard } from "./_guard.js"
import { buildTripPdf } from "./_trip-pdf.js"
import { meter } from "./_meter.js"

export const maxDuration = 60

/* ================================================================== *
 * BRAND - change colours and type here, nowhere else.
 *
 * Email clients do not load web fonts reliably (Gmail strips them), so
 * Bonny and Switzer cannot be used. These are the closest standard
 * pairing. The email will never look identical to the site; it should
 * read as unmistakably yours.
 * ================================================================== */

const GREEN = "rgb(38, 78, 51)"
const BEIGE = "rgb(249, 247, 239)"

// All six of these are TEXT colours -- verified, every one appears only as
// `color:`, never a border or a background. On this beige nothing below 78%
// opacity clears WCAG AA: the floor is 74.7% on plain beige and 77.5% on the
// tinted headline panel, which is the stricter of the two.
//
// Measured before this change, in LIGHT mode: 19 of 38 text elements passed.
// Body copy at .6 was 3.15:1 and the footer disclosure at .4 was 2.04:1.
// Dark mode was already fine at 37/38, which is why this went unnoticed --
// cream on near-black has far more headroom than green on beige.
//
// So there is exactly ONE secondary text colour available here, not five.
// The names are kept because the call sites read better with them, but they
// are deliberately the same value. If you want less emphasis, reach for size
// or weight, NOT opacity -- opacity is what broke this.
const SOFT = "rgba(38,78,51,.8)"
const G80 = SOFT
const G75 = SOFT
const G60 = SOFT
const G55 = SOFT
const G50 = SOFT
const G40 = SOFT
const RULE = "rgba(38,78,51,.3)"
const RULE_SOFT = "rgba(38,78,51,.1)"
const WASH = "rgba(38,78,51,.07)"

/* ---- Dark mode ----------------------------------------------------------
 * iOS Mail and Apple Mail force-invert any email that does not declare it
 * handles dark mode. Inverting a dark desaturated green lands it in mint/teal,
 * which is what the brand was turning into on a phone.
 *
 * Two parts, both needed:
 *   1. the color-scheme meta tags below, which STOP the forced inversion
 *   2. these colours, applied by media query, so dark mode is a design
 *      decision rather than an algorithm's guess
 *
 * The overrides need !important because inline styles otherwise win, and
 * inline is the only thing every client respects in the first place.
 *
 * Coverage is honest, not total: Apple Mail, iOS Mail and Outlook.com follow
 * this. The Gmail app applies its own transformation and largely ignores
 * prefers-color-scheme, so it stays approximate there - but the meta tags
 * still stop the worst of the hue shifting.
 */
const D_BG = "#121a14"          // near-black, green-biased
const D_PANEL = "rgb(31,64,42)" // masthead: lifted so it reads as a block
const D_INK = "rgb(240,237,226)"
const D_INK_SOFT = "rgba(240,237,226,.62)"
// 3.52:1 at .42 on the washed panel, which is the footer disclosure.
// The floor for AA on that background is .510.
const D_INK_FAINT = "rgba(240,237,226,.58)"
const D_RULE = "rgba(240,237,226,.22)"
const D_RULE_SOFT = "rgba(240,237,226,.12)"
const D_WASH = "rgba(240,237,226,.06)"

// [data-ogsc]/[data-ogsb] are what Outlook.com rewrites elements to in dark
// mode; without them it keeps the light colours and produces dark-on-dark.
const DARK_CSS = `
  :root { color-scheme: light dark; supported-color-schemes: light dark; }
  @media (prefers-color-scheme: dark) {
    .ae-bg, .ae-bg td { background-color: ${D_BG} !important; }
    .ae-panel { background-color: ${D_PANEL} !important; }
    .ae-wash { background-color: ${D_WASH} !important; }
    .ae-ink, .ae-ink a { color: ${D_INK} !important; }
    .ae-soft, .ae-soft a { color: ${D_INK_SOFT} !important; }
    .ae-faint, .ae-faint a { color: ${D_INK_FAINT} !important; }
    .ae-rule { border-color: ${D_RULE} !important; }
    .ae-rule-soft { border-color: ${D_RULE_SOFT} !important; }
  }
  [data-ogsc] .ae-bg { background-color: ${D_BG} !important; }
  [data-ogsc] .ae-panel { background-color: ${D_PANEL} !important; }
  [data-ogsc] .ae-wash { background-color: ${D_WASH} !important; }
  [data-ogsc] .ae-ink, [data-ogsc] .ae-ink a { color: ${D_INK} !important; }
  [data-ogsc] .ae-soft, [data-ogsc] .ae-soft a { color: ${D_INK_SOFT} !important; }
  [data-ogsc] .ae-faint, [data-ogsc] .ae-faint a { color: ${D_INK_FAINT} !important; }
  [data-ogsc] .ae-rule { border-color: ${D_RULE} !important; }
  [data-ogsc] .ae-rule-soft { border-color: ${D_RULE_SOFT} !important; }
`

// Multi-word family names MUST be quoted. An earlier version wrote
// `font-family:Helvetica Neue,sans-serif`, which is invalid CSS - several
// clients dropped the declaration and fell back to Times.
const SERIF = "Georgia,'Times New Roman',serif"
const SANS = "'Helvetica Neue',Helvetica,Arial,sans-serif"

/* ================================================================== *
 * COMPLIANCE
 * CAN-SPAM wants a real physical postal address on commercial mail and a
 * working unsubscribe path. Set these in the Vercel env before launch;
 * the footer omits any line whose variable is unset rather than printing
 * a placeholder. Punch list #6 is the plumbing being present, not the
 * compliance sign-off - and I am not a lawyer.
 * ================================================================== */

const SITE_URL = process.env.SITE_URL || "https://theawayedit.com"
const CONTACT_EMAIL = process.env.CONTACT_EMAIL || ""
const REPLY_TO = /^[^\s@<>,]+@[^\s@<>,]+\.[^\s@<>,]+$/.test(CONTACT_EMAIL.trim())
    ? CONTACT_EMAIL.trim()
    : ""
const MAILING_ADDRESS = process.env.MAILING_ADDRESS || ""
const PRIVACY_URL = process.env.PRIVACY_URL || ""
const UNSUBSCRIBE_URL = process.env.UNSUBSCRIBE_URL || ""

/* ================================================================== *
 * AFFILIATE MARKERS
 * Belt and braces. AwayEdit.tsx sets TP_MARKER = "" for launch, so links
 * should arrive clean already - but stripping here too means a stale
 * client build, or anything else calling this endpoint, cannot put a
 * marker into an email. Server-side, so it cannot be bypassed.
 *
 * EMAIL_STRIP_AFFILIATE=false disables it, only after confirming the
 * programme permits email distribution. Travelpayouts' terms are not
 * Amazon's.
 * ================================================================== */

const STRIP_AFFILIATE = process.env.EMAIL_STRIP_AFFILIATE !== "false"

const AFFILIATE_PARAMS = new Set([
    "marker", "shmarker", "trs",                    // Travelpayouts
    "aid", "label",                                 // Booking
    "partner", "partner_id", "partnerid", "pid",
    "mcid", "medium", "campaign",                   // GYG / Viator / generic
    "tag", "ascsubtag",                             // Amazon
    "affiliate", "aff", "aff_id", "refid", "ref_id",
    "irclickid", "clickid", "click_id", "subid", "sub_id", "trk", "trkid",
    "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
    "gclid", "fbclid",
])

/* ------------------------------------------------------------------ *
 * CONTRACT - what AwayEdit.tsx must now POST
 *
 * {
 *   email: "one@address.com",          // single string, never an array
 *   turnstileToken?: "...",
 *   trip: { destination, tripType, tripTiming, tripLength,
 *           numberOfPeople, budgetPerPerson },
 *   itinerary: {
 *     title, subtitle, summary,
 *     days: [{
 *       title: "Day 1 - Arrival",
 *       slots: [{ time, title, detail, cost, address?,
 *                 area?, booked?, url?, linkText?,     // Nov 2026, for the PDF
 *                 kind?: "do"|"eat"|"stay" }]          // colour in the glance
 *     }]
 *   },
 *   bookings: [{ group: "(1) Flights", items: [
 *     { label, detail, address?, links: [{ text, url }] }
 *   ]}],
 *   budget: {
 *     rows:  [{ label, amount, note, each?, group? }],   // note e.g. "from your plan"
 *     total: { label, amount, each?, group? },
 *     // Dec 2026, all optional: per person AND whole-group columns
 *     people?: 2, columns?: { each: "Each person", group: "Both of you" },
 *     budget?: { each, group, pct }, spare?: { label, each, group },
 *     footnote: "..."
 *   },
 *   checklist?: [{ category, items: ["..."] }],
 *   packing?:   [{ category, items: ["..."] }]
 * }
 *
 * Everything except `email` is optional. Unknown fields are ignored.
 * `address` is new and optional throughout; nothing breaks without it.
 * ------------------------------------------------------------------ */

// ---- coercion + escaping -------------------------------------------------

const MAX_SHORT = 300
const MAX_LONG = 3000
const MAX_DAYS = 62
const MAX_SLOTS = 20
const MAX_GROUPS = 15
const MAX_ITEMS = 160
const MAX_LINKS = 4
const MAX_ROWS = 40

function esc(v) {
    return String(v == null ? "" : v)
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;")
}

// Bounded plain string. Objects and arrays become "" rather than
// "[object Object]", so a nested payload cannot smuggle anything through.
function str(v, max = MAX_SHORT) {
    if (v == null) return ""
    if (typeof v === "object") return ""
    return String(v).slice(0, max)
}

function arr(v, max) {
    return Array.isArray(v) ? v.slice(0, max) : []
}

// Only http(s). Blocks javascript:, data:, vbscript: and friends.
function safeUrl(v) {
    const s = str(v, 2000)
    if (!s) return null
    try {
        const u = new URL(s)
        if (u.protocol !== "http:" && u.protocol !== "https:") return null
        return u
    } catch {
        return null
    }
}

// Scheme-check, then remove attribution and tracking parameters.
function linkUrl(v) {
    const u = safeUrl(v)
    if (!u) return null
    if (STRIP_AFFILIATE) {
        for (const key of [...u.searchParams.keys()]) {
            if (AFFILIATE_PARAMS.has(key.toLowerCase()))
                u.searchParams.delete(key)
        }
    }
    return u.toString()
}

// Deliberately strict: one address, no commas, no angle brackets, no display
// name. Resend accepts an array for `to`, so an unvalidated value here is a
// bulk-send primitive.
const EMAIL_RE = /^[^\s@,;<>"]+@[^\s@,;<>"]+\.[A-Za-z]{2,}$/

function validEmail(v) {
    if (typeof v !== "string") return null
    const s = v.trim()
    if (s.length < 5 || s.length > 254) return null
    if (!EMAIL_RE.test(s)) return null
    return s
}

// ---- renderers -----------------------------------------------------------

const cell = `padding:9px 0;border-bottom:1px solid ${RULE_SOFT};`

// A street address, rendered as a maps link. The href is built here from the
// escaped address text, never from a URL supplied by the caller, so this adds
// no new link surface.
function addressLine(raw, size) {
    const a = str(raw, MAX_SHORT)
    if (!a) return ""
    const px = size || 12
    const href =
        "https://www.google.com/maps/search/?api=1&query=" +
        encodeURIComponent(a)
    return `<div class="ae-soft" style="font-family:${SANS};font-size:${px}px;color:${G55};margin-top:4px;">
        <a class="ae-soft ae-rule-soft" href="${esc(href)}" style="color:${G55};text-decoration:none;border-bottom:1px solid ${RULE_SOFT};">${esc(a)}</a>
    </div>`
}

function renderItinerary(itin) {
    const days = arr(itin.days, MAX_DAYS)

    const dayHtml = days
        .map((d) => {
            const slots = arr(d.slots, MAX_SLOTS)
                .map((s) => {
                    const title = esc(str(s.title, MAX_SHORT))
                    if (!title) return ""
                    const time = esc(str(s.time, 60))
                    const detail = esc(str(s.detail, MAX_LONG))
                    const cost = esc(str(s.cost, 80))
                    return `<tr><td style="${cell}">
                        ${time ? `<div style="font-size:10px;letter-spacing:.12em;text-transform:uppercase;color:${G55};margin-bottom:3px;">${time}</div>` : ""}
                        <div style="font-size:15px;font-weight:600;color:${GREEN};">${title}</div>
                        ${detail ? `<div style="font-size:13px;line-height:1.55;color:${G75};margin-top:2px;">${detail}</div>` : ""}
                        ${addressLine(s.address)}
                        ${cost ? `<div style="font-size:12px;color:${G55};margin-top:3px;">${cost}</div>` : ""}
                    </td></tr>`
                })
                .filter(Boolean)
                .join("")

            if (!slots) return ""

            // page-break-inside keeps a day whole when this is printed to PDF.
            return `<div class="ae-day" style="margin-bottom:26px;page-break-inside:avoid;">
                <div style="font-size:12px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${GREEN};border-bottom:1px solid ${RULE};padding-bottom:7px;margin-bottom:6px;">${esc(str(d.title, 120))}</div>
                <table role="presentation" width="100%" style="border-collapse:collapse;">${slots}</table>
            </div>`
        })
        .filter(Boolean)
        .join("")

    const summary = esc(str(itin.summary, MAX_LONG))
    if (!dayHtml && !summary) return ""

    return `<div style="font-family:${SANS};">
        ${summary ? `<div style="font-size:14px;line-height:1.7;color:${G80};margin-bottom:26px;">${summary}</div>` : ""}
        ${dayHtml}
    </div>`
}

// withLinks:false renders labels as plain text. Retained for any future copy
// of this email that should carry no booking links.
function renderBookings(groups, opts) {
    const withLinks = !opts || opts.withLinks !== false
    const gs = arr(groups, MAX_GROUPS)
    if (!gs.length) return ""

    // Same hierarchy as the Book It tab on the site: a real booking action is
    // filled, a secondary option is outlined, and a Maps lookup is dashed --
    // so the shape of the button says what the words say. The attachment used
    // to render all three identically as underlined text.
    const pill = `display:inline-block;font-family:${SANS};font-size:10px;letter-spacing:.09em;text-transform:uppercase;font-weight:600;text-decoration:none;padding:8px 13px;margin:0 8px 6px 0;`
    const styleFor = (i, muted) =>
        muted
            ? `${pill}border:1px dashed ${RULE};color:${G60};font-weight:500;`
            : i === 0
              ? `${pill}background:${GREEN};color:${BEIGE};border:1px solid ${GREEN};`
              : `${pill}border:1px solid ${RULE};color:${GREEN};`
    // Dark-mode hooks. The filled pill keeps beige-on-green in both themes
    // (ae-panel lifts the green), so only its border needs re-colouring.
    const classFor = (i, muted) =>
        muted
            ? "ae-soft ae-rule"
            : i === 0
              ? "ae-panel ae-rule"
              : "ae-ink ae-rule"

    return gs
        .map((g) => {
            const rows = arr(g.items, MAX_ITEMS)
                .map((it) => {
                    const label = esc(str(it.label, MAX_SHORT))
                    if (!label) return ""
                    const detail = esc(str(it.detail, MAX_SHORT))
                    const addr = addressLine(it.address, 11)

                    const links = withLinks
                        ? arr(it.links, MAX_LINKS)
                              .map((l, i) => {
                                  const url = linkUrl(l.url)
                                  const text = esc(str(l.text, 60))
                                  if (!url || !text) return ""
                                  const muted = l.muted === true
                                  // The arrow earns its place on the action
                                  // button only; on every chip it was noise.
                                  const arrow = !muted && i === 0 ? " &rarr;" : ""
                                  return `<a class="${classFor(i, muted)}" href="${esc(url)}" style="${styleFor(i, muted)}">${text}${arrow}</a>`
                              })
                              .filter(Boolean)
                              .join("")
                        : ""

                    // A row the traveller already ticked arrives with no
                    // links and a detail line starting with a check mark.
                    const isDone = /^\s*\u2713/.test(str(it.detail, 80))
                    const gap = links || detail || addr ? "5px" : "0"
                    return `<div class="ae-rule-soft" style="padding:13px 0;border-bottom:1px solid ${RULE_SOFT};font-family:${SANS};font-size:14px;color:${GREEN};page-break-inside:avoid;">
                        <div class="${isDone ? "ae-soft" : "ae-ink"}" style="font-weight:500;margin-bottom:${gap};${isDone ? `color:${G60};` : ""}">${label}</div>
                        ${detail ? `<div class="ae-soft" style="font-size:12px;font-weight:300;color:${G60};">${detail}</div>` : ""}
                        ${addr}
                        ${links ? `<div style="margin-top:9px;">${links}</div>` : ""}
                    </div>`
                })
                .filter(Boolean)
                .join("")

            if (!rows) return ""

            return `<div style="margin-bottom:22px;">
                <div class="ae-ink ae-rule" style="font-family:${SANS};font-size:11px;font-weight:700;letter-spacing:.1em;text-transform:uppercase;color:${GREEN};border-bottom:1px solid ${RULE};padding-bottom:6px;margin-bottom:6px;">${esc(str(g.group, 120))}</div>
                ${rows}
            </div>`
        })
        .filter(Boolean)
        .join("")
}

// "Your days at a glance" (Nov 2026): one block per day, names and times only,
// coloured like the trip page (green = things to do, terracotta = places to
// eat). Deliberately no descriptions: the full day-by-day is the PDF, and this
// is what kept a 21-day trip well under Gmail's 102KB clip.
const TERRA = "rgb(166,90,56)"
function renderGlance(itin) {
    const days = arr(itin && itin.days, MAX_DAYS)
    const rows = days
        .map((d) => {
            const title = str(d && d.title, 120)
            const [date, theme] = title.split(" \u00b7 ")
            const items = arr(d && d.slots, MAX_SLOTS)
                .filter((x) => str(x && x.title, MAX_SHORT))
                .map((x) => {
                    const kind = ["eat", "stay", "do"].includes(x.kind) ? x.kind : x.kind ? "none" : "do"
                    const dot =
                        kind === "none"
                            ? `<span style="display:inline-block;width:8px;height:8px;margin-right:7px;"></span>`
                            : kind === "stay"
                            ? `<span style="display:inline-block;width:8px;height:8px;border:1px solid ${GREEN};margin-right:7px;"></span>`
                            : `<span style="display:inline-block;width:8px;height:8px;background:${kind === "eat" ? TERRA : GREEN};margin-right:7px;"></span>`
                    const time = str(x.time, 20)
                    const done = x.booked === true ? ` <span style="font-size:10px;letter-spacing:.08em;color:${GREEN};font-weight:700;">&#10003; BOOKED</span>` : ""
                    // A small table per item so a long name wraps in its own
                    // column on a phone instead of under the dot and time.
                    return `<table role="presentation" style="border-collapse:collapse;width:100%;"><tr>
                        <td valign="top" style="width:15px;padding:6px 0 3px;">${dot}</td>
                        <td valign="top" class="ae-soft" style="width:64px;padding:3px 6px 3px 0;font-size:12px;color:${G60};white-space:nowrap;">${esc(time)}</td>
                        <td valign="top" class="ae-ink" style="padding:3px 0;color:${GREEN};">${esc(str(x.title, MAX_SHORT))}${done}</td>
                    </tr></table>`
                })
                .join("")
            return `<tr>
                <td class="ae-rule-soft" valign="top" style="padding:10px 12px 10px 0;border-bottom:1px solid ${RULE_SOFT};width:92px;">
                    <div class="ae-ink" style="font-size:12px;font-weight:700;letter-spacing:.06em;text-transform:uppercase;color:${GREEN};">${esc(date || "")}</div>
                    ${theme ? `<div class="ae-soft" style="font-family:${SERIF};font-style:italic;font-size:12px;color:${G60};margin-top:2px;">${esc(theme)}</div>` : ""}
                </td>
                <td class="ae-rule-soft" valign="top" style="padding:10px 0;border-bottom:1px solid ${RULE_SOFT};font-size:13.5px;line-height:1.5;">
                    ${items || `<span class="ae-soft" style="color:${G60};font-style:italic;">Free. Wander.</span>`}
                </td>
            </tr>`
        })
        .join("")
    if (!rows) return ""
    return `<table role="presentation" width="100%" style="border-collapse:collapse;font-family:${SANS};">${rows}</table>
        <div class="ae-soft" style="font-family:${SANS};font-size:11px;color:${G60};margin-top:8px;">
            <span style="display:inline-block;width:8px;height:8px;background:${GREEN};margin-right:5px;"></span>Things to do
            &nbsp;&nbsp;<span style="display:inline-block;width:8px;height:8px;background:${TERRA};margin-right:5px;"></span>Places to eat
            &nbsp;&nbsp;&middot;&nbsp; ~ means a suggested time
        </div>`
}

// Dec 2026 (Bethany): per person vs the whole group was ambiguous ("Total per
// person - $6,532 for 2"). A client that sends `columns.group` gets two
// labelled columns everywhere; an older client gets the old single column.
// "1 travelers" read as a typo.
function travelers(n) {
    const s = str(n, 20)
    return `${s} traveler${s.trim() === "1" ? "" : "s"}`
}

function budgetCols(budget) {
    const cols = (budget && budget.columns) || {}
    const group = str(cols.group, 40)
    const rows = arr(budget && budget.rows, MAX_ROWS)
    const two = !!group && rows.some((r) => str(r && r.group, 40))
    return { two, each: str(cols.each, 40) || (two ? "Each person" : "Per person"), group }
}

function renderBudget(budget) {
    const rows = arr(budget && budget.rows, MAX_ROWS)
    if (!rows.length) return ""

    const noteStyle = `font-size:9px;letter-spacing:.08em;text-transform:uppercase;color:${G50};`

    const c = budgetCols(budget)
    const eachOf = (r) => esc(str(r && (r.each || r.amount), 40))
    const body = rows
        .map((r) => {
            const label = esc(str(r.label, MAX_SHORT))
            if (!label) return ""
            const note = esc(str(r.note, 60))
            return `<tr>
                <td style="${cell}">${label}${note ? ` <span style="${noteStyle}">${note}</span>` : ""}</td>
                <td style="${cell}text-align:right;">${eachOf(r)}</td>
                ${c.two ? `<td style="${cell}text-align:right;padding-left:14px;">${esc(str(r.group, 40))}</td>` : ""}
            </tr>`
        })
        .filter(Boolean)
        .join("")

    if (!body) return ""

    const t = budget && budget.total
    const tdT = `padding:11px 0;font-weight:700;border-top:2px solid ${GREEN};`
    const sp = budget && budget.spare
    const spRow =
        sp && str(sp.label, 80) && str(sp.each, 40)
            ? `<tr>
               <td style="padding:8px 0;color:${G60};">${esc(str(sp.label, 80))}</td>
               <td style="padding:8px 0;text-align:right;color:${G60};">${esc(str(sp.each, 40))}</td>
               ${c.two ? `<td style="padding:8px 0 8px 14px;text-align:right;color:${G60};">${esc(str(sp.group, 40))}</td>` : ""}
           </tr>`
            : ""
    const foot = t
        ? `<tfoot><tr>
               <td style="${tdT}">${c.two ? "Trip total" : esc(str(t.label, MAX_SHORT)) || "Total"}</td>
               <td style="${tdT}text-align:right;">${eachOf(t)}</td>
               ${c.two ? `<td style="${tdT}text-align:right;padding-left:14px;">${esc(str(t.group, 40))}</td>` : ""}
           </tr>${spRow}</tfoot>`
        : ""

    const footnote = esc(str(budget && budget.footnote, MAX_LONG))

    return `<table role="presentation" width="100%" style="border-collapse:collapse;font-family:${SANS};font-size:14px;color:${GREEN};">
        <thead><tr>
            <th style="text-align:left;padding:7px 0;font-size:10px;letter-spacing:.1em;text-transform:uppercase;border-bottom:1px solid ${RULE};">Category</th>
            <th style="text-align:right;padding:7px 0;font-size:10px;letter-spacing:.1em;text-transform:uppercase;border-bottom:1px solid ${RULE};">${esc(c.each)}</th>
            ${c.two ? `<th style="text-align:right;padding:7px 0 7px 14px;font-size:10px;letter-spacing:.1em;text-transform:uppercase;border-bottom:1px solid ${RULE};">${esc(c.group)}</th>` : ""}
        </tr></thead>
        <tbody>${body}</tbody>
        ${foot}
    </table>
    ${footnote ? `<div style="font-family:${SANS};font-size:12px;color:${G60};line-height:1.6;margin-top:10px;">${footnote}</div>` : ""}`
}

// The headline number, directly under the masthead. This is the first question
// anyone forwarded this email asks, and it used to sit at the very bottom
// under a table they had to read in order to answer it.
// budgetPerPerson arrives as whatever was typed at intake, usually bare digits
// like "3550". Every other figure in this email is formatted, so printing it
// raw read like a typo sitting next to "$2,462". Anything that already carries
// a currency mark or words is left exactly as the traveller wrote it.
function moneyish(v) {
    const s = String(v == null ? "" : v).trim()
    if (!s || /[^\d.,\s]/.test(s)) return s
    const n = Number(s.replace(/[,\s]/g, ""))
    if (!isFinite(n) || n <= 0) return s
    return "$" + Math.round(n).toLocaleString("en-US")
}

function renderHeadline(budget, trip) {
    const t = budget && budget.total
    const amount = esc(str(t && t.amount, 40))
    if (!amount) return ""
    const label = esc(str(t && t.label, MAX_SHORT)) || "Estimated total"
    const per = str(trip && trip.budgetPerPerson, 30)
    // Dec 2026: on a group trip, say plainly what is per person and what is
    // for everyone. Older clients (no columns.group) keep the old block.
    const c = budgetCols(budget)
    const bud = budget && budget.budget
    if (c.two && t) {
        const groupAmt = esc(str(t.group, 40))
        const budEach = esc(str(bud && bud.each, 40)) || esc(moneyish(per))
        const budGroup = esc(str(bud && bud.group, 40))
        const pct = Number(bud && bud.pct)
        const lbl = `font-family:${SANS};font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:${G55};margin-bottom:6px;`
        const num = `font-family:${SERIF};font-size:32px;font-weight:300;color:${GREEN};line-height:1;`
        const sub = `font-family:${SANS};font-size:12px;color:${G60};margin-top:6px;`
        return `<div class="ae-wash" style="background:${WASH};padding:24px 24px;text-align:center;">
        <table role="presentation" width="100%" style="border-collapse:collapse;"><tr>
            <td valign="top" width="50%" style="padding:0 8px;">
                <div class="ae-soft" style="${lbl}">${esc(c.each)}</div>
                <div class="ae-ink" style="${num}">${amount}</div>
                ${budEach ? `<div class="ae-soft" style="${sub}">of a ${budEach} budget</div>` : ""}
            </td>
            <td valign="top" width="50%" style="padding:0 8px;">
                <div class="ae-soft" style="${lbl}">${esc(c.group)}</div>
                <div class="ae-ink" style="${num}">${groupAmt}</div>
                ${budGroup ? `<div class="ae-soft" style="${sub}">of a ${budGroup} budget${isFinite(pct) && pct > 0 ? ` &middot; ${pct}%` : ""}</div>` : ""}
            </td>
        </tr></table>
    </div>`
    }

    return `<div class="ae-wash" style="background:${WASH};padding:28px 40px;text-align:center;">
        <div class="ae-soft" style="font-family:${SANS};font-size:10px;letter-spacing:.2em;text-transform:uppercase;color:${G55};margin-bottom:8px;">${label}</div>
        <div class="ae-ink" style="font-family:${SERIF};font-size:38px;font-weight:300;color:${GREEN};line-height:1;">${amount}</div>
        ${per ? `<div class="ae-soft" style="font-family:${SANS};font-size:12px;color:${G60};margin-top:10px;">Your budget was ${esc(moneyish(per))} per person</div>` : ""}
    </div>`
}

function renderCategoryList(sections) {
    const ss = arr(sections, MAX_GROUPS)
    if (!ss.length) return ""

    return ss
        .map((s) => {
            const items = arr(s.items, MAX_ITEMS)
                .map((i) => esc(str(i, MAX_SHORT)))
                .filter(Boolean)
                .map((i) => `<li style="margin-bottom:6px;">${i}</li>`)
                .join("")
            if (!items) return ""
            return `<div style="margin-bottom:20px;">
                <div style="font-family:${SANS};font-size:11px;font-weight:700;letter-spacing:.08em;text-transform:uppercase;color:${GREEN};margin-bottom:8px;">${esc(str(s.category, 120))}</div>
                <ul style="font-family:${SANS};font-size:14px;font-weight:300;color:${GREEN};line-height:1.7;margin:0;padding-left:20px;">${items}</ul>
            </div>`
        })
        .filter(Boolean)
        .join("")
}

function renderFooter() {
    const small = `font-family:${SANS};font-size:11px;color:${G50};line-height:1.6;`
    const bits = [
        `<p class="ae-ink" style="font-family:${SERIF};font-size:22px;font-weight:300;color:${GREEN};margin:0 0 8px;">The Away Edit</p>`,
    ]

    const contact = [SITE_URL.replace(/^https?:\/\//, ""), CONTACT_EMAIL]
        .filter(Boolean)
        .map(esc)
        .join(" &nbsp;&middot;&nbsp; ")
    if (contact) bits.push(`<p class="ae-soft" style="${small}margin:0 0 10px;">${contact}</p>`)

    // CAN-SPAM: physical postal address.
    if (MAILING_ADDRESS)
        bits.push(`<p class="ae-soft" style="${small}margin:0 0 10px;">${esc(MAILING_ADDRESS)}</p>`)

    const links = []
    if (PRIVACY_URL)
        links.push(`<a href="${esc(PRIVACY_URL)}" style="color:${G60};">Privacy policy</a>`)
    if (UNSUBSCRIBE_URL)
        links.push(`<a href="${esc(UNSUBSCRIBE_URL)}" style="color:${G60};">Unsubscribe</a>`)
    if (links.length)
        bits.push(`<p class="ae-soft" style="${small}margin:0 0 10px;">${links.join(" &nbsp;&middot;&nbsp; ")}</p>`)

    bits.push(
        `<p class="ae-faint" style="font-family:${SANS};font-size:10px;color:${G40};margin:0;">You own every booking in this plan - The Away Edit books nothing on your behalf. Please verify all venues, prices and availability independently before confirming.</p>`
    )

    return `<div class="ae-rule" style="border-top:1px solid ${RULE};padding-top:32px;text-align:center;">${bits.join("")}</div>`
}

// ---- attachments ---------------------------------------------------------
//
// Three files, deliberately. The body is a covering note; these carry the
// trip. Keeping them out of the body is also what stops Gmail clipping a long
// trip at 102KB - a 21-day itinerary rendered inline exceeded that and was
// silently truncated mid-plan.
//
// They are HTML wearing Office extensions, which is how they have always
// worked: Word and Excel open them, and they carry the same escaped data as
// everything else, so there is no new injection surface. Note that phones
// handle .doc poorly - a real PDF would open cleanly everywhere, and pdfkit
// could produce one server-side without a headless browser if that becomes
// worth doing.

const toB64 = (s) => Buffer.from(s, "utf-8").toString("base64")

function docWrap(inner) {
    return `<!DOCTYPE html>
<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:w="urn:schemas-microsoft-com:office:word" xmlns="http://www.w3.org/TR/REC-html40">
<head><meta charset="utf-8" /><title>The Away Edit</title>
<style>
  body { font-family: ${SERIF}; color: ${GREEN}; padding: 32px; line-height: 1.6; }
  h1 { font-weight: 300; font-size: 26px; margin: 0 0 6px; }
  h2 { font-size: 12px; letter-spacing: 0.14em; text-transform: uppercase; border-bottom: 1px solid ${RULE}; padding-bottom: 6px; margin: 28px 0 14px; font-family: ${SANS}; }
  .brand { font-size: 11px; letter-spacing: 0.2em; text-transform: uppercase; color: ${G60}; font-family: ${SANS}; }
  .meta { font-size: 11px; letter-spacing: 0.1em; text-transform: uppercase; color: ${G60}; font-family: ${SANS}; margin: 0 0 20px; }
  table { width: 100%; border-collapse: collapse; }
  .disclaimer { font-size: 10px; color: ${G50}; border-top: 1px solid ${RULE_SOFT}; padding-top: 10px; margin-top: 28px; font-family: ${SANS}; }
</style></head>
<body>
  <p class="brand">The Away Edit</p>
  ${inner}
  <p class="disclaimer">This plan was drafted by AI, then checked against real flight and hotel prices and Google&#8217;s place listings where we could find them. AI can still get details wrong. You own every booking in this plan - always verify venues, prices and availability before booking.</p>
</body></html>`
}

// ---- handler -------------------------------------------------------------

async function handler(req, res) {
    if (req.method !== "POST") return res.status(405).end()

    const body = req.body || {}

    const email = validEmail(body.email)
    if (!email) {
        // Same message whether missing or malformed - no probing feedback.
        return res.status(400).json({ error: "A valid email address is required" })
    }

    // NOTE: Turnstile enforcement was removed, not forgotten. The client has
    // no widget and sends no token, so gating on TURNSTILE_SECRET_KEY meant
    // that setting that variable silently broke email for everyone with no
    // way to diagnose it. To re-enable: add the widget to AwayEdit.tsx, send
    // `turnstileToken` in the payload, and restore the siteverify call here.
    // Until then the rate limiter below (3/hour per IP, 100/day) is the guard.

    const trip = body.trip || {}
    const itin = body.itinerary || {}
    const title = str(itin.title, 200) || "Your Away Edit"
    const subtitle = str(itin.subtitle, 200)

    // Budget-per-person moved out of this line and into the headline block,
    // where it belongs next to the total it is being compared against.
    //
    // Destination and dates are deliberately NOT here: the subtitle directly
    // above already carries both, and printing them twice made the top of the
    // email read as a stutter. What is left is what the subtitle does not say.
    const metaLine = [
        /^no occasion$/i.test(str(trip.tripType)) ? "" : str(trip.tripType),
        trip.tripLength ? `${str(trip.tripLength, 20)} nights` : "",
        trip.numberOfPeople ? travelers(trip.numberOfPeople) : "",
    ]
        .filter(Boolean)
        .map(esc)
        .join(" &nbsp;&middot;&nbsp; ")

    // ...unless there is no subtitle, in which case this is the only place
    // they would appear at all.
    const metaFull = subtitle
        ? metaLine
        : [str(trip.destination), str(trip.tripTiming), metaLine]
              .filter(Boolean)
              .map((s, i) => (i === 2 ? s : esc(s)))
              .join(" &nbsp;&middot;&nbsp; ")

    // Findable in a search box a year later: place first, dates in brackets.
    // Just the city - "Queenstown, New Zealand" plus a date range runs past
    // what a phone shows, and the country is never the part being searched for.
    const dest = str(trip.destination, 120)
    const city = dest.split(",")[0].trim() || dest
    const when = str(trip.tripTiming, 80)
    const subjectLine = city
        ? `Your trip to ${city}${when ? ` (${when})` : ""}`
        : `Your trip - ${title}`

    const headlineHtml = renderHeadline(body.budget, trip)
    const itinHtml = renderItinerary(itin)
    const bookingsHtml = renderBookings(body.bookings)
    const budgetHtml = renderBudget(body.budget)
    const checklistHtml = renderCategoryList(body.checklist)
    const packingHtml = renderCategoryList(body.packing)

    // ---- the three attachments, built from the same escaped data ----

    const fileBase = `The Away Edit - ${str(trip.destination) || title}`
        .replace(/[^\w\s.-]/g, "")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 80)

    const metaPlain = subtitle || metaLine
        ? `<p class="meta">${[esc(subtitle), metaLine].filter(Boolean).join(" &nbsp;&middot;&nbsp; ")}</p>`
        : ""

    // 1) Guest copy - itinerary and packing only, no booking links at all.
    //    The one meant to be forwarded to whoever is coming.
    const guestDoc = docWrap(
        `<h1>${esc(title)}</h1>${metaPlain}` +
            itinHtml +
            (packingHtml ? `<h2>Packing List</h2>${packingHtml}` : "")
    )

    // The booking list is NOT an attachment any more -- it is in the body,
    // where a link is a link. Only the itinerary and the budget are files.
    //
    // Nov 2026: the itinerary is now a real PDF (same layout as "Save as PDF"
    // on the trip page), because phones open .doc badly or not at all. Built
    // from the same capped, plain-text data; links go through linkUrl(). If
    // the PDF cannot be built for any reason, the old .doc is sent instead so
    // the email never goes out empty-handed.
    const attachments = []
    try {
        const bookGroups = arr(body.bookings, MAX_GROUPS)
        const first = bookGroups.find((g) => /book these first/i.test(str(g && g.group, 120)))
        const firstLabel = first ? str(arr(first.items, 1)[0] && arr(first.items, 1)[0].label, MAX_SHORT) : ""
        const t = body.budget && body.budget.total
        const per = str(trip.budgetPerPerson, 30)
        const bc = budgetCols(body.budget)
        const bb = body.budget && body.budget.budget
        const sp = body.budget && body.budget.spare
        // Dec 2026: the masthead number says per person, and on a group
        // trip the line under it gives the group total and group budget.
        const headLabel = bc.two
            ? `per person \u00b7 ${str(t && t.group, 40)} for ${bc.group.replace(/^(Both|All)/, (m) => m.toLowerCase())}`
            : bc.each === "Your trip"
              ? "for your trip"
              : str(t && t.label, MAX_SHORT)
        const budgetLine = bc.two && bb && str(bb.each, 40)
            ? `Your budget: ${str(bb.each, 40)} per person${str(bb.group, 40) ? ` (${str(bb.group, 40)} together)` : ""}${Number(bb.pct) > 0 ? ` \u00b7 ${Math.round(Number(bb.pct))}% used` : ""}`
            : per
              ? `Your budget was ${moneyish(per)} per person`
              : ""
        const pdf = await buildTripPdf({
            title,
            subtitle,
            meta: [
                str(trip.tripType),
                trip.numberOfPeople ? travelers(trip.numberOfPeople) : "",
            ].filter(Boolean).join(" \u00b7 "),
            total: t ? { label: headLabel, amount: str(t.each || t.amount, 40) } : null,
            budgetLine,
            bookFirst: firstLabel,
            budget: body.budget
                ? {
                      rows: arr(body.budget.rows, MAX_ROWS).map((r) => ({
                          label: str(r && r.label, MAX_SHORT),
                          amount: str(r && r.amount, 40),
                          each: str(r && r.each, 40),
                          group: bc.two ? str(r && r.group, 40) : "",
                          note: str(r && r.note, 60),
                      })),
                      columns: { each: bc.each, group: bc.two ? bc.group : "" },
                      spare: sp
                          ? { label: str(sp.label, 80), each: str(sp.each, 40), group: bc.two ? str(sp.group, 40) : "" }
                          : null,
                      total: t
                          ? {
                                label: str(t.label, MAX_SHORT),
                                amount: str(t.amount, 40),
                                each: str(t.each, 40),
                                group: bc.two ? str(t.group, 40) : "",
                            }
                          : null,
                      footnote: str(body.budget.footnote, MAX_LONG),
                  }
                : null,
            days: arr(itin.days, MAX_DAYS).map((d) => ({
                title: str(d && d.title, 120),
                slots: arr(d && d.slots, MAX_SLOTS).map((x) => ({
                    time: str(x && x.time, 60),
                    title: str(x && x.title, MAX_SHORT),
                    detail: str(x && x.detail, MAX_LONG),
                    cost: str(x && x.cost, 80),
                    area: str(x && x.area, 80),
                    booked: !!(x && x.booked === true),
                    url: (x && linkUrl(x.url)) || "",
                    linkText: str(x && x.linkText, 40),
                })),
            })),
        })
        attachments.push({
            filename: `${fileBase} - Itinerary.pdf`,
            content: Buffer.from(pdf).toString("base64"),
        })
    } catch (err) {
        console.error("[send-email] pdf failed, sending .doc", err)
        attachments.push({ filename: `${fileBase} - Itinerary.doc`, content: toB64(guestDoc) })
    }

    // Nov 2026: the budget spreadsheet is no longer attached. The full
    // breakdown is the last section of the PDF, and phones open .xls badly;
    // one clear attachment beats two.

    // Name the files in the covering note, so nobody has to open one to find
    // out which is which.
    const isPdf = attachments.some((a) => /\.pdf$/.test(a.filename))
    const glanceHtml = renderGlance(itin)

    // Inbox preview line (the grey text under the subject). Set on purpose
    // instead of letting the client show whatever text comes first.
    const nDays = arr(itin.days, MAX_DAYS).length
    const firstGroup = arr(body.bookings, MAX_GROUPS).find((g) => /book these first/i.test(str(g && g.group, 120)))
    const firstCount = firstGroup
        ? str(arr(firstGroup.items, 1)[0] && arr(firstGroup.items, 1)[0].label, MAX_SHORT).split(" \u00b7 ").filter(Boolean).length
        : 0
    const totalAmt = str(body.budget && body.budget.total && body.budget.total.amount, 40)
    const preheader = [
        nDays ? `${nDays} days in ${city || "your trip"}` : "",
        totalAmt ? `${totalAmt} each` : "",
        firstCount ? `${firstCount} thing${firstCount === 1 ? "" : "s"} to book first` : "",
    ]
        .filter(Boolean)
        .join(" \u00b7 ")

    const note = `font-family:${SANS};font-size:14px;line-height:1.75;color:${G80};margin:0 0 16px;`
    const eyebrow = `font-family:${SANS};font-size:10px;letter-spacing:0.22em;text-transform:uppercase;color:${GREEN};margin:0 0 14px;border-bottom:1px solid ${RULE};padding-bottom:10px;`

    const emailHTML = `<!DOCTYPE html>
<html>
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <!-- These two are what stop iOS Mail and Apple Mail force-inverting the
       palette. Without them a dark green gets algorithmically flipped and
       comes out teal. They must be present even if DARK_CSS is stripped. -->
  <meta name="color-scheme" content="light dark">
  <meta name="supported-color-schemes" content="light dark">
  <title>${esc(title)}</title>
  <style>${DARK_CSS}</style>
</head>
<body class="ae-bg" style="margin:0;padding:0;background-color:${BEIGE};font-family:${SERIF};">
  <div style="display:none;max-height:0;overflow:hidden;mso-hide:all;font-size:1px;line-height:1px;color:${BEIGE};opacity:0;">${esc(preheader)}${"&#847;&zwnj;&nbsp;".repeat(60)}</div>
  <div class="ae-bg" style="max-width:640px;margin:0 auto;padding:0;background-color:${BEIGE};">

    <div class="ae-panel" style="background:${GREEN};padding:48px 40px 40px;text-align:center;">
      <p style="font-family:${SANS};font-size:10px;letter-spacing:0.25em;text-transform:uppercase;color:rgba(249,247,239,0.72);margin:0 0 12px;">Your Curated Itinerary</p>
      <h1 style="font-family:${SERIF};font-weight:300;font-size:42px;color:${BEIGE};margin:0;letter-spacing:0.04em;">The Away Edit</h1>
    </div>

    <div style="padding:36px 40px 0;text-align:center;">
      <div class="ae-ink" style="font-family:${SERIF};font-size:26px;font-weight:400;color:${GREEN};line-height:1.3;">${esc(title)}</div>
      ${subtitle ? `<div class="ae-soft" style="font-family:${SANS};font-size:11px;letter-spacing:0.16em;text-transform:uppercase;color:${G55};margin-top:10px;">${esc(subtitle)}</div>` : ""}
    </div>

    ${
        metaFull
            ? `<div style="padding:14px 40px 10px;text-align:center;">
                   <p class="ae-soft" style="font-family:${SANS};font-size:11px;letter-spacing:0.12em;text-transform:uppercase;color:${G60};margin:0;line-height:1.9;">${metaFull}</p>
               </div>`
            : ""
    }

    ${headlineHtml}

    <div style="padding:30px 40px 40px;">
      ${
          glanceHtml
              ? `<p class="ae-ink ae-rule" style="${eyebrow}">Your days at a glance</p>${glanceHtml}<div style="height:30px"></div>`
              : ""
      }

      ${
          bookingsHtml
              ? `<p class="ae-ink ae-rule" style="${eyebrow}">What to book</p>${bookingsHtml}<div style="height:12px"></div>`
              : ""
      }

      <div class="ae-wash" style="background:${WASH};padding:18px 20px;margin:6px 0 30px;font-family:${SANS};">
        <div class="ae-ink" style="font-size:14px;font-weight:600;color:${GREEN};margin-bottom:4px;">&#128206;&nbsp; Your full trip is attached${isPdf ? " as a PDF" : ""}</div>
        <div class="ae-soft" style="font-size:13px;line-height:1.6;color:${G60};">Every day with times, descriptions and links, plus the full budget. Ready to print, or forward to whoever is coming.</div>
      </div>

      <p class="ae-soft" style="font-family:${SANS};font-size:12px;line-height:1.7;color:${G60};margin:0 0 30px;">This plan was drafted by AI, then checked against real flight and hotel prices and Google&#8217;s place listings where we could find them. AI can still get details wrong. Every booking is yours to make, and The Away Edit reserves nothing on your behalf, so check venues, prices, opening hours and availability before you commit.</p>

      ${renderFooter()}
    </div>
  </div>
</body>
</html>`

    // Plain-text version alongside the designed one: better deliverability,
    // and readable anywhere.
    const plainText = [
        title,
        subtitle,
        totalAmt ? `About ${totalAmt} per person` : "",
        "",
        "YOUR DAYS",
        ...arr(itin.days, MAX_DAYS).map(
            (d) =>
                str(d && d.title, 120) +
                "\n" +
                arr(d && d.slots, MAX_SLOTS)
                    .filter((x) => str(x && x.title, MAX_SHORT))
                    .map((x) => `  ${str(x.time, 20)}  ${str(x.title, MAX_SHORT)}${x.booked === true ? " (booked)" : ""}`)
                    .join("\n")
        ),
        "",
        "WHAT TO BOOK",
        ...arr(body.bookings, MAX_GROUPS).flatMap((g) =>
            arr(g && g.items, MAX_ITEMS).map((it) => {
                const l = arr(it && it.links, MAX_LINKS).map((x) => linkUrl(x && x.url)).find(Boolean)
                return `- ${str(it && it.label, MAX_SHORT)}${l ? " " + l : ""}`
            })
        ),
        "",
        "Your full trip is attached as a PDF.",
        "This plan was drafted by AI, then checked against real flight and hotel prices and Google's place listings where we could find them. AI can still get details wrong, so check venues, prices, opening hours and availability before you book.",
        "You own every booking in this plan; The Away Edit books nothing on your behalf.",
    ]
        .filter((x) => x !== null)
        .join("\n")
        .slice(0, 60000)

    try {
        const response = await fetch("https://api.resend.com/emails", {
            method: "POST",
            headers: {
                Authorization: `Bearer ${process.env.RESEND_API_KEY}`,
                "Content-Type": "application/json",
            },
            body: JSON.stringify({
                from: process.env.FROM_EMAIL,
                // Replies go to CONTACT_EMAIL (a real inbox you read); the
                // sender shown stays FROM_EMAIL. Skipped if it is not a
                // plain, valid address, so a typo cannot break sending.
                ...(REPLY_TO ? { reply_to: REPLY_TO } : {}),
                to: email, // validated single address
                subject: subjectLine,
                html: emailHTML,
                text: plainText,
                attachments,
                ...(UNSUBSCRIBE_URL
                    ? {
                          headers: {
                              "List-Unsubscribe": `<${UNSUBSCRIBE_URL}>`,
                              "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
                          },
                      }
                    : {}),
            }),
        })

        const data = await response.json().catch(() => null)

        if (!response.ok) {
            console.error("[send-email] resend error", data)
            await meter({ email_failed: 1 })
            return res.status(502).json({ error: "Failed to send email" })
        }

        await meter({ email_sent: 1 })
        return res.status(200).json({ success: true })
    } catch (err) {
        console.error("[send-email] unexpected", err)
        await meter({ email_failed: 1 })
        return res.status(500).json({ error: "Unexpected error" })
    }
}

export default withGuard(handler, {
    prefix: "email",
    limit: 3,
    windowSec: 3600,
    dailyCap: 100,
})
