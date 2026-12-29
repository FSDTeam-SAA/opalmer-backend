import crypto from 'crypto';
import { RequestHandler } from 'express';
import { getOptionalEnv } from '../config/env';

/**
 * "Open in AchieverPlus" from the guardian invitation email.
 *
 * Email clients (Gmail in particular) strip custom URL schemes, so the email
 * links to an HTTPS page on the API domain. That page then hands the Student
 * ID and Invitation Code to the app through `achieverplus://link-child`.
 *
 * Public base URL of this API (no trailing slash). Optional `PUBLIC_API_URL`
 * env var, e.g. `https://api.classpulse.info` (staging/local can override).
 */
export const DEFAULT_PUBLIC_API_URL = 'https://api.classpulse.info';
export const publicApiUrl = () =>
  (getOptionalEnv('PUBLIC_API_URL') ?? DEFAULT_PUBLIC_API_URL).replace(/\/+$/, '');

export const APP_LINK_SCHEME = 'achieverplus';

// Student IDs are school-assigned strings; codes are 12 hex characters today.
// Both are restricted to URL/HTML-inert characters, so nothing else is echoed.
const STUDENT_ID = /^[A-Za-z0-9._@+-]{1,64}$/;
const INVITE_CODE = /^[A-Za-z0-9]{1,32}$/;
export const isValidLinkStudentId = (value: unknown): value is string =>
  typeof value === 'string' && STUDENT_ID.test(value);
export const isValidLinkCode = (value: unknown): value is string =>
  typeof value === 'string' && INVITE_CODE.test(value);

const query = (studentId: string, code: string) =>
  `sid=${encodeURIComponent(studentId)}&code=${encodeURIComponent(code)}`;

/** HTTPS link for the email, or null when the values can't be carried safely. */
export const linkChildWebUrl = (studentId: string, code: string) =>
  isValidLinkStudentId(studentId) && isValidLinkCode(code)
    ? `${publicApiUrl()}/link-child?${query(studentId, code)}`
    : null;

/** Custom-scheme link the app registers (iOS CFBundleURLTypes / Android intent-filter). */
export const linkChildAppUrl = (studentId: string, code: string) =>
  `${APP_LINK_SCHEME}://link-child?${query(studentId, code)}`;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));

export const linkChildCsp = (nonce: string) => [
  "default-src 'none'",
  `style-src 'nonce-${nonce}'`,
  `script-src 'nonce-${nonce}'`,
  "img-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
  "frame-ancestors 'none'",
].join('; ');

const STYLE = `
body{margin:0;background:#f4eef7;font-family:'Segoe UI',Roboto,Helvetica,Arial,sans-serif;color:#2b2233}
main{max-width:480px;margin:0 auto;padding:32px 20px}
.card{background:#fff;border-radius:16px;padding:28px 22px;box-shadow:0 4px 24px rgba(135,29,173,.10)}
.brand{font-size:24px;font-weight:800;color:#871dad;text-align:center;margin-bottom:18px}
.brand span{color:#c04fd8}
h1{font-size:21px;margin:0 0 10px}
p{font-size:15px;line-height:23px;color:#5b5363;margin:0 0 16px}
.btn{display:block;text-align:center;background:#871dad;color:#fff;text-decoration:none;font-size:17px;font-weight:700;padding:16px;border-radius:12px;margin:8px 0 22px}
.label{font-size:12px;color:#8a7f93;text-transform:uppercase;letter-spacing:1px;margin:14px 0 6px}
.value{border:2px dashed #871dad;border-radius:10px;padding:12px;font-family:'Courier New',Consolas,monospace;font-size:22px;font-weight:700;letter-spacing:2px;color:#871dad;text-align:center;word-break:break-all;user-select:all;-webkit-user-select:all}
.note{font-size:13px;color:#8a7f93;margin-top:20px}`;

const page = (nonce: string, body: string, script = '') => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow">
<title>Link your child - AchieverPlus</title>
<style nonce="${nonce}">${STYLE}</style>
</head>
<body><main><div class="card"><div class="brand">Achiever<span>Plus</span></div>${body}</div></main>${script}</body>
</html>`;

const INSTALL_HELP = `<p class="note">Don&#39;t have the app? Install AchieverPlus, sign in as a parent, then go to <strong>Add child</strong> and enter the Student ID and Invitation Code.</p>`;

/** Page for `GET /link-child?sid=&code=`. Only echoes validated URL values. */
export function renderLinkChildPage(studentId: unknown, code: unknown, nonce: string) {
  if (!isValidLinkStudentId(studentId) || !isValidLinkCode(code)) {
    return {
      status: 400,
      html: page(nonce, `<h1>This link is incomplete</h1>
<p>Open the AchieverPlus app, sign in as a parent, then go to <strong>Add child</strong> and enter the Student ID and Invitation Code from your invitation email.</p>`),
    };
  }
  const appUrl = escapeHtml(linkChildAppUrl(studentId, code));
  // JSON in a script: escape "<" so the value can never close the tag.
  const appUrlJson = JSON.stringify(linkChildAppUrl(studentId, code)).replace(/</g, '\\u003c');
  return {
    status: 200,
    html: page(nonce, `<h1>Link your child</h1>
<p>Tap the button to open AchieverPlus. The Student ID and Invitation Code will be filled in for you.</p>
<a class="btn" id="open-app" href="${appUrl}">Open AchieverPlus</a>
<div class="label">Student ID</div><div class="value">${escapeHtml(studentId)}</div>
<div class="label">Invitation Code</div><div class="value">${escapeHtml(code)}</div>
${INSTALL_HELP}`, `<script nonce="${nonce}">window.location.href=${appUrlJson};</script>`),
  };
}

export const linkChildPage: RequestHandler = (req, res) => {
  const nonce = crypto.randomBytes(16).toString('base64');
  const one = (value: unknown) => (Array.isArray(value) ? undefined : value);
  const { status, html } = renderLinkChildPage(one(req.query.sid), one(req.query.code), nonce);
  res.setHeader('Content-Security-Policy', linkChildCsp(nonce));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  // The invitation code is a single-use credential: keep it out of caches.
  res.setHeader('Cache-Control', 'no-store');
  res.status(status).type('html').send(html);
};
