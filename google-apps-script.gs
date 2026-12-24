/**
 * Eric Deng Ultimate — form intake (Premium Application + Qualification flow)
 * ============================================================================
 *
 * Handles form submissions from:
 *   - index.html               (Premium Application modal — types: 'lead', 'application')
 *   - apply/index.html         (qualification flow — types: 'qualification_lead', 'qualification_application')
 *   - qualification/index.html (quick fit-check flow — types: 'coaching_fit_lead', 'coaching_fit_application')
 *   - level-up-by-christmas-workshop/index.html ("Join $9" — type: 'lockin_lite_lead';
 *                                            VIP "$9 Deposit" — type: 'lockin_vip_lead')
 *   - program-application/index.html (step 1 Continue — type: 'program_application_lead';
 *                                     application form — type: 'program_application'; both sent as POSTs)
 *   - giveaway/index.html      (2027 New Year Giveaway entry form — type: 'giveaway_entry'; sent as a POST)
 *   - free-coaching-session/index.html (Free Live Coaching Session registration — type: 'coaching_session_registration'; sent as a POST)
 *
 * This is a fresh, standalone script — not tied to whatever project used to
 * back the old APPS_SCRIPT_URL. It doesn't read anything from that old
 * project; it's self-contained.
 *
 * ── Setup ────────────────────────────────────────────────────────────────
 * 1. Create a new Google Sheet (any name, e.g. "Eric Deng Ultimate — Forms").
 * 2. In that Sheet: Extensions > Apps Script. Delete the default code and
 *    paste this whole file in.
 * 3. Project Settings (gear icon, left sidebar) > Script Properties > Add:
 *
 *      NOTIFY_EMAIL                        required — where alert emails go
 *      MAILERLITE_API_KEY                  optional — from MailerLite > Integrations > Developer API
 *      MAILERLITE_GROUP_LEAD_ID            optional — group for apply-page leads (step 1, before finishing the application)
 *      MAILERLITE_GROUP_QUALIFIED_ID       optional — group for qualified apply-page applicants
 *      MAILERLITE_GROUP_NOT_QUALIFIED_ID   optional — group for not-qualified apply-page applicants
 *      MAILERLITE_GROUP_PREMIUM_ID         optional — group for homepage Premium Application submissions
 *      MAILERLITE_GROUP_LOCKIN_LITE_ID     optional — group for "Join $9" leads; defaults to the "Master Email List" group (150925648614917820)
 *      MAILERLITE_GROUP_LOCKIN_VIP_ID      optional — overrides the built-in "2027 Challenge VIP" group (201810746446710725)
 *      MAILERLITE_GROUP_MASTER_ID          optional — overrides the built-in "Master Email List" group (150925648614917820)
 *
 *    Anything left blank is simply skipped (e.g. no MAILERLITE_API_KEY means
 *    no MailerLite calls at all, but Sheets + email still work).
 *
 * 4. Deploy > New deployment > type "Web app":
 *      Execute as:      Me
 *      Who has access:  Anyone
 *    Click Deploy, authorize the requested permissions, and copy the
 *    resulting /exec URL.
 * 5. Paste that URL into APPS_SCRIPT_URL in BOTH index.html and
 *    apply/index.html, replacing the old one.
 *
 * Every submission lands in one of these sheet tabs (auto-created on first
 * write, no need to create them manually):
 *   "Premium Application Leads"   — homepage modal, step 1
 *   "Qualification Leads"         — apply page, step 1
 *   "Coaching Fit Leads"          — qualification page, contact step
 *   "Lock In Lite Leads"          — Lock In page, "Join $9" (before Stripe checkout)
 *   "Lock In VIP Leads"           — Lock In page, VIP "$9 Deposit" (before Stripe checkout)
 *   "Program Applications"        — EVERY full application, from every form (one column per
 *                                   question; the "Form" column says which form it came from)
 *   "Giveaway Entries"            — giveaway page entry form
 *
 * ── Updating an existing deployment (keeps the same /exec URL) ─────────────
 * Paste the new code over the old, save, then Deploy > Manage deployments >
 * pencil icon on the live deployment > Version: "New version" > Deploy.
 * (Creating a NEW deployment would give a different URL.)
 */

// ── Entry point ─────────────────────────────────────────────────────────

function doGet(e) {
  try {
    const p = cleanParams_(e.parameter || {});
    if (tooManyRequests_()) return jsonResponse_({ ok: false, error: 'Busy - please try again in a minute.' });
    switch (p.type) {
      case 'lead':
        return handlePremiumLead_(p);
      case 'application':
        return handlePremiumApplication_(p);
      case 'qualification_lead':
        return handleQualificationLead_(p);
      case 'qualification_application':
        return handleQualificationApplication_(p);
      case 'coaching_fit_lead':
        return handleCoachingFitLead_(p);
      case 'coaching_fit_application':
        return handleCoachingFitApplication_(p);
      case 'lockin_lite_lead':
        return handleLockInLiteLead_(p);
      case 'lockin_vip_lead':
        return handleLockInVipLead_(p);
      case 'program_application_lead':
        return handleProgramApplicationLead_(p);
      case 'program_application':
        return handleProgramApplication_(p);
      case 'giveaway_entry':
        return handleGiveawayEntry_(p);
      case 'coaching_session_registration':
        return handleCoachingSessionRegistration_(p);
      default:
        return jsonResponse_({ ok: false, error: 'Unknown or missing type' });
    }
  } catch (err) {
    console.error(err && err.stack || String(err));   // full detail goes to Executions log, not to the browser
    return jsonResponse_({ ok: false, error: 'Something went wrong' });
  }
}

// ── Input safety ────────────────────────────────────────────────────────
// The /exec URL is public (it has to be, for the forms to work), so anyone can
// send it anything. These keep junk or hostile input from doing damage.

const MAX_FIELD_CHARS = 5000;      // any single answer
const MAX_ANSWERS_CHARS = 100000;  // the whole program-application answers list
const MAX_ANSWERS = 60;            // questions per application
const MAX_LABEL_CHARS = 150;       // question label (becomes a column heading)
const MAX_COLUMNS = 150;           // hard cap on columns in the applications tab
const MAX_REQUESTS_PER_MINUTE = 60;

// Copies every incoming field as a plain string, cut to a sane length.
function cleanParams_(raw) {
  const p = {};
  Object.keys(raw).forEach(k => {
    p[k] = String(raw[k] == null ? '' : raw[k]).slice(0, k === 'answers' ? MAX_ANSWERS_CHARS : MAX_FIELD_CHARS);
  });
  return p;
}

// Google Sheets treats text starting with = + - @ as a formula. A submitted
// "=IMPORTXML(...)" could otherwise run in your sheet and leak data.
// A leading apostrophe makes Sheets store it as plain text (the ' isn't shown).
function sheetSafe_(v) {
  return (typeof v === 'string' && /^[=+\-@\t\r]/.test(v)) ? "'" + v : v;
}

// Simple flood guard: refuses requests past MAX_REQUESTS_PER_MINUTE across the
// whole site (real traffic is far below this), so a bot can't flood the sheet,
// MailerLite or your inbox.
function tooManyRequests_() {
  const cache = CacheService.getScriptCache();
  const key = 'rl_' + Math.floor(Date.now() / 60000);
  const n = Number(cache.get(key) || 0) + 1;
  cache.put(key, String(n), 120);
  return n > MAX_REQUESTS_PER_MINUTE;
}

function isEmail_(s) {
  return typeof s === 'string' && s.length <= 254 && /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]{2,}$/.test(s);
}

// Form POSTs (program-application sends one so long answers fit) arrive with
// the same e.parameter shape as GETs, so they share the router above.
function doPost(e) {
  return doGet(e);
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

// ── Premium Application (index.html) ───────────────────────────────────

function handlePremiumLead_(p) {
  appendRow_('Premium Application Leads',
    ['Timestamp', 'Name', 'Email', 'Instagram', 'Source'],
    [p.timestamp, p.name, p.email, p.instagram, p.source]
  );
  return jsonResponse_({ ok: true });
}

function handlePremiumApplication_(p) {
  appendApplication_('Premium Applications',
    ['Timestamp', 'Name', 'Email', 'Instagram', 'Experience', 'Level',
     'Biggest Challenge', 'Why Now', 'Teammate Qualities',
     'Investment OK?', 'Ready To Start?', 'Not-Ready Reason', 'Source'],
    [p.timestamp, p.name, p.email, p.instagram, p.experience, p.level,
     p.focus_areas, p.why_now, p.teammate_qualities,
     p.investment_ok, p.ready_to_start, p.not_ready_reason, p.source]
  );

  sendNotifyEmail_(
    `New Premium Application: ${p.name || ''}`,
    [
      `Name: ${p.name || ''}`,
      `Email: ${p.email || ''}`,
      `Instagram: ${p.instagram || ''}`,
      '',
      `Experience: ${p.experience || ''}`,
      `Level: ${p.level || ''}`,
      `Biggest challenge: ${p.focus_areas || ''}`,
      `Why now: ${p.why_now || ''}`,
      `Teammate qualities: ${p.teammate_qualities || ''}`,
      `Investment OK? ${p.investment_ok || ''}`,
      `Ready to start? ${p.ready_to_start || ''}`,
      p.not_ready_reason ? `Not-ready reason: ${p.not_ready_reason}` : null,
      '',
      `Submitted: ${p.timestamp || ''}`
    ].filter(Boolean).join('\n')
  );

  syncToMailerLite_(p.email, p.name, '', mlGroupId_('MAILERLITE_GROUP_PREMIUM_ID'));

  return jsonResponse_({ ok: true });
}

// ── Qualification flow (apply/index.html) ──────────────────────────────

function handleQualificationLead_(p) {
  appendRow_('Qualification Leads',
    ['Timestamp', 'First Name', 'Last Name', 'Email', 'Source'],
    [p.timestamp, p.firstName, p.lastName, p.email, p.source]
  );

  // Sync to MailerLite immediately — this is step 1 (contact info only), so
  // they land here even if they never finish the qualifying questions.
  syncToMailerLite_(p.email, p.firstName, p.lastName, mlGroupId_('MAILERLITE_GROUP_LEAD_ID'));

  return jsonResponse_({ ok: true });
}

function handleQualificationApplication_(p) {
  const qualified = p.qualified === 'true';

  appendApplication_('Qualification Applications',
    ['Timestamp', 'Status', 'Exit Reason', 'First Name', 'Last Name', 'Email', 'Instagram',
     'Q1: Where they mostly play', 'Q1 Other (if specified)',
     'Q2: Can commit to structured training', 'Q3: Prepared to invest financially',
     'Q4: How soon looking to start', 'Source', 'Situation outside ultimate'],
    [p.timestamp, qualified ? 'Qualified' : 'Not qualified', p.exitReason || '',
     p.firstName, p.lastName, p.email, p.instagram || '',
     p.q1, p.q1Other || '', p.q2, p.q3, p.q4, p.source, p.situation || '']
  );

  sendNotifyEmail_(
    `New application (${qualified ? 'QUALIFIED ✅' : 'not qualified'}): ${p.firstName || ''} ${p.lastName || ''}`.trim(),
    [
      `Status: ${qualified ? 'Qualified' : 'Not qualified'}`,
      p.exitReason ? `Exit reason: ${p.exitReason}` : null,
      '',
      `Name: ${p.firstName || ''} ${p.lastName || ''}`,
      `Email: ${p.email || ''}`,
      p.instagram ? `Instagram: ${p.instagram}` : null,
      '',
      `Q1 (where they mostly play): ${p.q1 || ''}`,
      p.q1Other ? `Q1 other: ${p.q1Other}` : null,
      `Situation outside ultimate: ${p.situation || ''}`,
      `Q2 (structured training commitment): ${p.q2 || ''}`,
      `Q3 (prepared to invest financially): ${p.q3 || ''}`,
      `Q4 (how soon looking to start): ${p.q4 || ''}`,
      '',
      `Submitted: ${p.timestamp || ''}`
    ].filter(Boolean).join('\n')
  );

  const groupId = qualified
    ? mlGroupId_('MAILERLITE_GROUP_QUALIFIED_ID')
    : mlGroupId_('MAILERLITE_GROUP_NOT_QUALIFIED_ID');
  syncToMailerLite_(p.email, p.firstName, p.lastName, groupId);

  return jsonResponse_({ ok: true });
}

// ── Quick fit-check flow (qualification/index.html) ─────────────────────

// No MailerLite sync on this flow — it only collects a first name, and
// MailerLite requires an email to create/update a subscriber.

function handleCoachingFitLead_(p) {
  appendRow_('Coaching Fit Leads',
    ['Timestamp', 'First Name', 'Instagram', 'Source'],
    [p.timestamp, p.firstName, p.instagram || '', p.source]
  );

  return jsonResponse_({ ok: true });
}

function handleCoachingFitApplication_(p) {
  const qualified = p.qualified === 'true';

  appendApplication_('Coaching Fit Applications',
    ['Timestamp', 'Status', 'Exit Reason', 'First Name', 'Instagram',
     'Where They Mostly Play', 'Struggling With', 'Training Gaps', 'Primary Skill', 'Scenario',
     'Ready To Invest?', 'Timeline', 'Need', 'Source'],
    [p.timestamp, qualified ? 'Qualified' : 'Not qualified', p.exitReason || '',
     p.firstName, p.instagram || '',
     p.playLocation, p.struggles, p.gaps, p.primarySkill, p.scenario,
     p.budget, p.timeline, p.need, p.source]
  );

  sendNotifyEmail_(
    `New fit check (${qualified ? 'QUALIFIED ✅' : 'not qualified'}): ${p.firstName || ''}`.trim(),
    [
      `Status: ${qualified ? 'Qualified' : 'Not qualified'}`,
      p.exitReason ? `Exit reason: ${p.exitReason}` : null,
      '',
      `Name: ${p.firstName || ''}`,
      p.instagram ? `Instagram: ${p.instagram}` : null,
      '',
      `Where they mostly play: ${p.playLocation || ''}`,
      `Struggling with: ${p.struggles || ''}`,
      `Training gaps: ${p.gaps || ''}`,
      `Primary skill: ${p.primarySkill || ''}`,
      `Scenario: ${p.scenario || ''}`,
      `Ready to invest? ${p.budget || ''}`,
      `Timeline: ${p.timeline || ''}`,
      `Need: ${p.need || ''}`,
      '',
      `Submitted: ${p.timestamp || ''}`
    ].filter(Boolean).join('\n')
  );

  return jsonResponse_({ ok: true });
}

// ── Level Up by Christmas Workshop (level-up-by-christmas-workshop/index.html) ──

// "Join $9" collects first name + email, then sends the person to Stripe.
// Saved here before payment, so this is everyone who STARTED checkout -
// Stripe's dashboard shows who actually paid.
function handleLockInLiteLead_(p) {
  appendRow_('Lock In Lite Leads',
    ['Timestamp', 'First Name', 'Email', 'Source'],
    [p.timestamp, p.firstName, p.email, p.source]
  );

  sendNotifyEmail_(
    `Lock In Lite checkout started: ${p.firstName || ''}`.trim(),
    [
      `Name: ${p.firstName || ''}`,
      `Email: ${p.email || ''}`,
      '',
      'They were sent to the $9 Stripe checkout - check Stripe to confirm payment.',
      `Submitted: ${p.timestamp || ''}`
    ].join('\n')
  );

  // MailerLite group "Master Email List" (changed from "2027 Challenge LITE",
  // 201733058542438260, on 2026-11-11). A MAILERLITE_GROUP_LOCKIN_LITE_ID
  // script property, if set, overrides it.
  syncToMailerLite_(p.email, p.firstName, '', mlGroupId_('MAILERLITE_GROUP_LOCKIN_LITE_ID') || MASTER_EMAIL_LIST_GROUP_ID);

  return jsonResponse_({ ok: true });
}

// VIP "Save Your Spot - $9 Deposit" collects first name + email, then sends the
// person to the deposit Stripe checkout. Saved before payment, so this is
// everyone who STARTED checkout - Stripe's dashboard shows who actually paid.
function handleLockInVipLead_(p) {
  appendRow_('Lock In VIP Leads',
    ['Timestamp', 'First Name', 'Email', 'Source'],
    [p.timestamp, p.firstName, p.email, p.source]
  );

  sendNotifyEmail_(
    `Lock In VIP deposit checkout started: ${p.firstName || ''}`.trim(),
    [
      `Name: ${p.firstName || ''}`,
      `Email: ${p.email || ''}`,
      '',
      'They were sent to the $9 VIP deposit Stripe checkout - check Stripe to confirm payment.',
      `Submitted: ${p.timestamp || ''}`
    ].join('\n')
  );

  // MailerLite group "2027 Challenge VIP" (string, same reason as the LITE ID).
  // A MAILERLITE_GROUP_LOCKIN_VIP_ID script property, if set, overrides it.
  const LOCKIN_VIP_GROUP_ID = '201810746446710725';
  syncToMailerLite_(p.email, p.firstName, '', mlGroupId_('MAILERLITE_GROUP_LOCKIN_VIP_ID') || LOCKIN_VIP_GROUP_ID);

  return jsonResponse_({ ok: true });
}

// ── Program application (program-application/index.html) ───────────────

// MailerLite group "Master Email List" (string, same reason as the LITE ID).
// A MAILERLITE_GROUP_MASTER_ID script property, if set, overrides it.
const MASTER_EMAIL_LIST_GROUP_ID = '150925648614917820';

// Step 1's Continue: the same early sync as handleQualificationLead_, so they're
// on the list even if they never finish the remaining questions.
function handleProgramApplicationLead_(p) {
  syncToMailerLite_(p.email, p.firstName, p.lastName, mlGroupId_('MAILERLITE_GROUP_MASTER_ID') || MASTER_EMAIL_LIST_GROUP_ID);
  return jsonResponse_({ ok: true });
}

// p.answers is a JSON list of [question label, answer] pairs in page order.
// The labels ARE the column headings: a new or reworded question on the page
// gets its own new column automatically, so editing the questions never
// needs a change (or redeploy) here.
function handleProgramApplication_(p) {
  let answers = [];
  try { answers = JSON.parse(p.answers || '[]'); } catch (_) { answers = []; }
  if (!Array.isArray(answers)) answers = [];
  answers = answers
    .filter(a => Array.isArray(a) && a.length >= 2)
    .slice(0, MAX_ANSWERS)
    .map(a => [String(a[0]).trim().slice(0, MAX_LABEL_CHARS), String(a[1] == null ? '' : a[1]).slice(0, MAX_FIELD_CHARS)])
    .filter(a => a[0]);
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  addApplication_('Growth Squad application', p.timestamp, p.source, answers);

  const get = label => (answers.find(a => a[0] === label) || [])[1] || '';
  const name = `${get('First Name')} ${get('Last Name')}`.trim();
  const notifyEmail = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL');
  if (notifyEmail) {
    const options = isEmail_(get('Email')) ? { replyTo: get('Email') } : {};   // hit Reply to answer the applicant
    try {
      MailApp.sendEmail(notifyEmail, `New program application: ${name}`.slice(0, 200),
        answers.map(([label, value]) => `${label}: ${value}`).join('\n\n') +
        `\n\nSubmitted: ${p.timestamp || ''}\nSheet: ${ss.getUrl()}`,
        options);
    } catch (err) {
      console.error('Notify email failed: ' + err);   // e.g. daily email quota used up - the Sheet row is already saved
    }
  }

  // Again on submit, in case the step 1 sync failed or they went back and changed their email.
  syncToMailerLite_(get('Email'), get('First Name'), get('Last Name'), mlGroupId_('MAILERLITE_GROUP_MASTER_ID') || MASTER_EMAIL_LIST_GROUP_ID);

  return jsonResponse_({ ok: true });
}

// ── One tab for every application ───────────────────────────────────────
//
// Every application form writes to the "Program Applications" tab. The "Form"
// column says which form it came from; each question has its own column, and
// a form only fills the columns it asks about. Where two forms ask the same
// thing, RENAME points them at the same column.

const APPLICATIONS_TAB = 'Program Applications';

// Old per-form tab name -> { form: label for the Form column, rename: old column heading -> shared heading }
const APP_FORMS = {
  'Qualification Applications': {
    form: 'Apply page',
    rename: {
      'Q1: Where they mostly play': 'Where They Play',
      'Q1 Other (if specified)': 'Where They Play (Other)',
      'Situation outside ultimate': 'Scenario Outside Ultimate',
      'Q2: Can commit to structured training': 'Can Commit To Structured Training',
      'Q3: Prepared to invest financially': 'Prepared To Invest Financially',
      'Q4: How soon looking to start': 'How Soon To Start'
    }
  },
  'Coaching Fit Applications': {
    form: 'Fit check / skill assessment',
    rename: {
      'Where They Mostly Play': 'Where They Play',
      'Ready To Invest?': 'Prepared To Invest Financially',
      'Timeline': 'How Soon To Start'
    }
  },
  'Premium Applications': {
    form: 'Premium application (old homepage)',
    rename: {
      'Name': 'First Name',
      'Biggest Challenge': 'Holding Them Back',
      'Why Now': 'Why Us / Why Now',
      'Teammate Qualities': 'Good Teammate Qualities',
      'Investment OK?': 'Prepared To Invest Financially'
    }
  }
};

// Used by the older forms' handlers: same header/row they used to write to
// their own tab, now added to the shared tab instead.
function appendApplication_(oldTab, header, row) {
  const cfg = APP_FORMS[oldTab];
  let timestamp = '', source = '';
  const answers = [];
  header.forEach((h, i) => {
    const v = row[i];
    if (h === 'Timestamp') timestamp = v;
    else if (h === 'Source') source = v;
    else answers.push([cfg.rename[h] || h, v]);
  });
  addApplication_(cfg.form, timestamp, source, answers);
}

// answers: [column heading, value] pairs. New headings get a new column at the end.
function addApplication_(form, timestamp, source, answers) {
  const sheet = applicationsSheet_();
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  const extra = [];   // answers that would need a column past MAX_COLUMNS
  answers.forEach(([label, value]) => {
    if (header.indexOf(label) === -1 && value !== '' && value != null) {
      if (header.length >= MAX_COLUMNS) { extra.push(`${label}: ${value}`); return; }
      header.push(label);
      sheet.getRange(1, header.length).setValue(sheetSafe_(label));
    }
  });
  if (extra.length && header.indexOf('Extra Answers') === -1 && header.length < MAX_COLUMNS + 1) {
    header.push('Extra Answers');
    sheet.getRange(1, header.length).setValue('Extra Answers');
  }
  const row = header.map(() => '');
  row[header.indexOf('Timestamp')] = timestamp || new Date().toISOString();
  row[header.indexOf('Form')] = form;
  row[header.indexOf('Source')] = source || '';
  answers.forEach(([label, value]) => {
    const i = header.indexOf(label);
    if (i !== -1 && value != null) row[i] = value;
  });
  if (extra.length) row[header.indexOf('Extra Answers')] = extra.join('\n').slice(0, MAX_FIELD_CHARS);
  sheet.appendRow(row.map(sheetSafe_));
}

// The shared tab, created if missing, with a "Form" column right after Timestamp.
function applicationsSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(APPLICATIONS_TAB);
  if (!sheet) {
    sheet = ss.insertSheet(APPLICATIONS_TAB);
    sheet.appendRow(['Timestamp', 'Form', 'Source']);
    sheet.setFrozenRows(1);
    return sheet;
  }
  const header = sheet.getRange(1, 1, 1, sheet.getLastColumn()).getValues()[0];
  if (header.indexOf('Form') === -1) {
    // Tab made before forms were merged: every row in it so far is a Growth Squad application
    sheet.insertColumnAfter(1);
    sheet.getRange(1, 2).setValue('Form');
    const n = sheet.getLastRow() - 1;
    if (n > 0) sheet.getRange(2, 2, n, 1).setValue('Growth Squad application');
  }
  return sheet;
}

// ── Run ONCE by hand after updating: copies everything already in the old
// "Qualification Applications", "Coaching Fit Applications" and "Premium
// Applications" tabs into "Program Applications", then sorts it oldest to
// newest. The old tabs are left untouched as a backup. Won't run twice.
function mergeOldApplicationTabs() {
  const props = PropertiesService.getScriptProperties();
  if (props.getProperty('OLD_APPLICATION_TABS_MERGED')) {
    Logger.log('Already merged on ' + props.getProperty('OLD_APPLICATION_TABS_MERGED') + ' - nothing to do.');
    return;
  }
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let copied = 0;
  Object.keys(APP_FORMS).forEach(tab => {
    const old = ss.getSheetByName(tab);
    if (!old || old.getLastRow() < 2) return;
    const data = old.getDataRange().getValues();
    const header = data[0];
    data.slice(1).forEach(row => {
      if (row.every(v => v === '')) return;
      appendApplication_(tab, header, row.map(v => v instanceof Date ? v.toISOString() : v));
      copied++;
    });
  });

  // Oldest first
  const sheet = applicationsSheet_();
  const n = sheet.getLastRow() - 1;
  if (n > 1) {
    const range = sheet.getRange(2, 1, n, sheet.getLastColumn());
    const time = v => { const t = new Date(v).getTime(); return isNaN(t) ? 0 : t; };
    range.setValues(range.getValues().sort((a, b) => time(a[0]) - time(b[0])));
  }
  props.setProperty('OLD_APPLICATION_TABS_MERGED', new Date().toISOString());
  Logger.log('Copied ' + copied + ' old applications into ' + APPLICATIONS_TAB + '.');
}

// ── Shared helpers ──────────────────────────────────────────────────────

// ── 2027 New Year Giveaway (giveaway/index.html) ──────────────

// WhatsApp message for winners (PLACEHOLDER wording - Eric to finalise). {name} becomes their first name.
// Each entry row gets a link that opens WhatsApp with this message ready to send.
// Only an email reply accepts a prize; this message just points them to the email.
const GIVEAWAY_WHATSAPP_MESSAGE =
  "Hi {name}, it's Eric from Eric Deng Ultimate. Congrats – you've been picked as a winner in our 2027 New Year Giveaway! 🎉\n\n" +
  "I've just sent you an email with the details. To accept your prize, reply to that email within 24 hours. " +
  "If you can't see it, check your spam or promotions folder.";

function whatsAppLink_(phone, firstName) {
  const digits = String(phone || '').replace(/\D/g, '');
  if (digits.length < 6) return '';
  const name = String(firstName || '').trim().split(/\s+/)[0] || 'there';
  return 'https://wa.me/' + digits + '?text=' + encodeURIComponent(GIVEAWAY_WHATSAPP_MESSAGE.replace('{name}', name));
}

function handleGiveawayEntry_(p) {
  // Bot trap: the form has a hidden "hp_check" field people never see (and browsers don't autofill).
  // Bots fill every field, so anything in it means a bot. Pretend it worked, but save nothing
  // and add no one to MailerLite.
  if (String(p.hp_check || '').trim()) return jsonResponse_({ ok: true });
  // Junk guard: a real entry always has a first name and a valid email (the form requires both).
  p.email = String(p.email || '').trim();
  if (!String(p.firstName || '').trim() || !isEmail_(p.email)) return jsonResponse_({ ok: false, error: 'Missing name or email' });

  // Referral bonus: if this person entered through a friend's link and wins, the friend wins the same prize.
  // Look the friend up now so the row already shows who referred them, and flag anything to double-check.
  const check = giveawayChecks_(p);
  const referrer = check.referrer;
  appendRow_('Giveaway Entries',
    ['Timestamp', 'First Name', 'Last Name', 'Email', 'Phone', 'Country', 'Situation', 'Why They Deserve To Win', 'Source',
     'Referral Code', 'Referred By (code)', 'Referred By (name)', 'Referred By (email)', 'WhatsApp (winners only)', 'Flags'],
    [p.timestamp, p.firstName, p.lastName, p.email, p.phone, p.phoneCountry, p.situation, p.why, p.source,
     p.referralCode, p.referredBy, referrer ? referrer.name : (p.referredBy ? 'Not found' : ''), referrer ? referrer.email : '', whatsAppLink_(p.phone, p.firstName),
     check.flags.join('; ')]
  );

  sendNotifyEmail_(
    `Giveaway entry: ${p.firstName || ''} ${p.lastName || ''}`.trim(),
    [
      `Name: ${p.firstName || ''} ${p.lastName || ''}`,
      `Email: ${p.email || ''}`,
      `Phone: ${p.phone || ''}`,
      `Country: ${p.phoneCountry || ''}`,
      `Situation: ${p.situation || ''}`,
      '',
      'Why they deserve to win:',
      p.why || '',
      '',
      `Referral code: ${p.referralCode || ''}`,
      `Referred by: ${referrer ? referrer.name + ' (' + referrer.email + ')' : (p.referredBy || 'nobody')}`,
      check.flags.length ? `Flags: ${check.flags.join('; ')}` : null,
      `Submitted: ${p.timestamp || ''}`
    ].filter(v => v !== null).join('\n')
  );

  // Entrants agreed to emails on the form, so they join the Master Email List.
  syncToMailerLite_(p.email, p.firstName, p.lastName, mlGroupId_('MAILERLITE_GROUP_MASTER_ID') || MASTER_EMAIL_LIST_GROUP_ID);
  // ...and the giveaway's own group (added 2026-12-24). MailerLite adds the
  // subscriber to this group without taking them out of the Master Email List.
  syncToMailerLite_(p.email, p.firstName, p.lastName, GIVEAWAY_2027_GROUP_ID);

  return jsonResponse_({ ok: true });
}

// MailerLite group for 2027 New Year Giveaway entrants (string, same reason as the LITE ID).
const GIVEAWAY_2027_GROUP_ID = '207704221844243573';

// ── Free Live Coaching Session (free-coaching-session/index.html) ───────────────────────

function handleCoachingSessionRegistration_(p) {
  // No Google Sheet row for these (Eric's call): just the notification email + MailerLite.
  sendNotifyEmail_(
    `Coaching session registration: ${p.firstName || ''}`.trim(),
    [
      `Name: ${p.firstName || ''}`,
      `Email: ${p.email || ''}`,
      `Busy player aged 24-35: ${p.busyAged || ''}`,
      `Mainly plays: ${p.wherePlay || ''}`,
      `Outside ultimate: ${p.situation || ''}`,
      '',
      `Submitted: ${p.timestamp || ''}`
    ].join('\n')
  );

  // Registrants agreed to emails on the form, so they join the Master Email List.
  syncToMailerLite_(p.email, p.firstName, '', mlGroupId_('MAILERLITE_GROUP_MASTER_ID') || MASTER_EMAIL_LIST_GROUP_ID);

  return jsonResponse_({ ok: true });
}

// Looks through earlier entries (Giveaway Entries tab) for:
//   - the referrer: the FIRST entrant who used the code in p.referredBy. Using the first one means a
//     later entry that copies someone else's code can't take over their referrals.
//   - things for Eric to double-check (nothing is rejected): the same email or phone entered before
//     (one entry per person), a referral code copied from an earlier entry, or someone referring themselves.
// Returns { referrer: {name, email} or null, flags: [text, ...] }.
function giveawayChecks_(p) {
  const out = { referrer: null, flags: [] };
  const sheet = SpreadsheetApp.getActiveSpreadsheet().getSheetByName('Giveaway Entries');
  if (!sheet || sheet.getLastRow() < 2) return out;
  const rows = sheet.getDataRange().getValues();
  const head = rows[0].map(String);
  const c = name => head.indexOf(name);
  const cCode = c('Referral Code'), cFirst = c('First Name'), cLast = c('Last Name'), cEmail = c('Email'), cPhone = c('Phone');
  const norm = v => String(v == null ? '' : v).trim().toLowerCase();
  const digits = v => String(v == null ? '' : v).replace(/\D/g, '');
  const refCode = norm(p.referredBy), myCode = norm(p.referralCode), myEmail = norm(p.email), myPhone = digits(p.phone);
  let refRow = null;
  for (let r = 1; r < rows.length; r++) {
    const row = rows[r], n = r + 1;   // n = the row number shown in the sheet
    const code = cCode >= 0 ? norm(row[cCode]) : '';
    if (refCode && !out.referrer && code === refCode) {
      out.referrer = { name: (row[cFirst] + ' ' + row[cLast]).trim(), email: String(row[cEmail]) };
      refRow = row;
    }
    if (cEmail >= 0 && myEmail && norm(row[cEmail]) === myEmail) out.flags.push('Same email as row ' + n);
    if (cPhone >= 0 && myPhone.length >= 6 && digits(row[cPhone]) === myPhone) out.flags.push('Same phone as row ' + n);
    if (myCode && code === myCode) out.flags.push('Referral code copied from row ' + n);
  }
  if (refRow && ((myEmail && norm(refRow[cEmail]) === myEmail) || (myPhone.length >= 6 && cPhone >= 0 && digits(refRow[cPhone]) === myPhone))) {
    out.flags.push('Referred themselves');
  }
  if (out.flags.length > 6) out.flags = out.flags.slice(0, 6).concat(['and more']);
  return out;
}

// ── Helpers ─────────────────────────────────────────────────────────────

function appendRow_(sheetName, header, row) {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(sheetName);
  if (!sheet) {
    sheet = ss.insertSheet(sheetName);
    sheet.appendRow(header);
  } else if (sheet.getLastColumn() < header.length) {
    // A question was added at the end since this tab was made: label the new column(s)
    const have = sheet.getLastColumn();
    sheet.getRange(1, have + 1, 1, header.length - have).setValues([header.slice(have)]);
  }
  sheet.appendRow(row.map(v => sheetSafe_(v == null ? '' : v)));
}

// Never lets a failed alert email (e.g. daily quota used up) stop the rest -
// the Sheet row and MailerLite sync still happen.
function sendNotifyEmail_(subject, body) {
  const notifyEmail = PropertiesService.getScriptProperties().getProperty('NOTIFY_EMAIL');
  if (!notifyEmail) return;
  try {
    MailApp.sendEmail(notifyEmail, String(subject).slice(0, 200), body);
  } catch (err) {
    console.error('Notify email failed: ' + err);
  }
}

function mlGroupId_(propertyName) {
  return PropertiesService.getScriptProperties().getProperty(propertyName) || '';
}

function syncToMailerLite_(email, firstName, lastName, groupId) {
  const apiKey = PropertiesService.getScriptProperties().getProperty('MAILERLITE_API_KEY');
  email = String(email || '').trim();
  if (!email) return;
  if (!isEmail_(email)) {
    logMailerLiteError_(email.slice(0, 100), groupId, 'skipped', 'Not a valid email address');
    return;
  }
  if (!apiKey) {
    logMailerLiteError_(email, groupId, 'skipped', 'MAILERLITE_API_KEY script property is not set');
    return;
  }

  // MailerLite "Connect" API (current, as of 2024+). If your account is
  // still on the legacy MailerLite Classic API, this endpoint/auth header
  // is different — let me know and I'll adjust.
  const payload = {
    email: email,
    fields: {
      name: firstName || '',
      last_name: lastName || ''
    },
    groups: groupId ? [groupId] : []
  };

  try {
    const res = UrlFetchApp.fetch('https://connect.mailerlite.com/api/subscribers', {
      method: 'post',
      contentType: 'application/json',
      headers: { Authorization: 'Bearer ' + apiKey },
      payload: JSON.stringify(payload),
      muteHttpExceptions: true
    });
    const code = res.getResponseCode();
    // 200 = existing subscriber updated, 201 = new subscriber created
    if (code !== 200 && code !== 201) {
      logMailerLiteError_(email, groupId, code, res.getContentText());
    }
  } catch (err) {
    logMailerLiteError_(email, groupId, 'exception', String(err));
  }
}

// Failed MailerLite syncs land in a "MailerLite Errors" tab so they're visible
// (e.g. a mistyped group ID or an expired API key) instead of failing silently.
function logMailerLiteError_(email, groupId, code, detail) {
  appendRow_('MailerLite Errors',
    ['Timestamp', 'Email', 'Group ID', 'Response code', 'Detail'],
    [new Date().toISOString(), email, groupId || '(none)', String(code), String(detail).slice(0, 500)]
  );
}
