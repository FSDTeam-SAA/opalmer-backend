import { linkChildWebUrl } from './linkChild';

const escapeHtml = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
}[character]!));

type GuardianInvitationEmail = {
  studentName: string;
  studentId: string;
  code: string;
  expiresAt: Date;
};

const formatExpiry = (date: Date) =>
  date.toLocaleString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', year: 'numeric',
    hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short',
  });

const BRAND = '#871dad';
const FONT = "'Segoe UI', Roboto, Helvetica, Arial, sans-serif";

const step = (n: number, text: string) => `
                <tr>
                  <td width="38" valign="top" style="padding:0 0 14px">
                    <div style="width:26px;height:26px;line-height:26px;border-radius:13px;background:${BRAND};color:#ffffff;font-size:13px;font-weight:700;text-align:center">${n}</div>
                  </td>
                  <td valign="top" style="padding:3px 0 14px;font-size:15px;line-height:22px;color:#3f3a45">${text}</td>
                </tr>`;

/** The two steps a parent follows (client wording). Shared by HTML and text. */
export const GUARDIAN_INVITATION_STEPS = [
  'Sign in to the AchieverPlus Parent Section using your provided credentials.',
  'Enter or paste the Student ID and Invitation Code, then select Link Student.',
] as const;
const STEPS = GUARDIAN_INVITATION_STEPS;

// A label above a large monospace value on its own line, easy to select and
// copy on phones (no other text shares the box).
const copyBox = (label: string, value: string) => `
                    <div style="font-size:12px;color:#8a7f93;text-transform:uppercase;letter-spacing:1px;margin-bottom:6px">${label}</div>
                    <div style="background:#ffffff;border:2px dashed ${BRAND};border-radius:10px;padding:12px 16px;font-family:'Courier New',Consolas,monospace;font-size:24px;font-weight:700;letter-spacing:3px;color:${BRAND};text-align:center;word-break:break-all">${value}</div>`;

/**
 * Guardian invitation email. Table-based layout with inline styles so it
 * renders consistently in Gmail, Outlook and mobile mail apps. Returns a
 * plain-text alternative too, which helps keep it out of spam.
 */
export function guardianInvitationEmail({ studentName, studentId, code, expiresAt }: GuardianInvitationEmail) {
  const name = escapeHtml(studentName);
  const id = escapeHtml(studentId);
  const safeCode = escapeHtml(code);
  const expiry = escapeHtml(formatExpiry(expiresAt));
  // HTTPS link (custom schemes are stripped by Gmail) to a page that opens the
  // app's Link Student form prefilled. The manual steps below stay as fallback.
  const openUrl = linkChildWebUrl(studentId, code);
  const openButton = openUrl ? `

          <tr>
            <td align="center" style="padding:4px 32px 20px">
              <table role="presentation" cellpadding="0" cellspacing="0">
                <tr>
                  <td align="center" bgcolor="${BRAND}" style="border-radius:12px">
                    <a href="${escapeHtml(openUrl)}" target="_blank" style="display:inline-block;padding:15px 34px;font-size:17px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:12px;font-family:${FONT}">Open in AchieverPlus</a>
                  </td>
                </tr>
              </table>
              <div style="font-size:13px;line-height:20px;color:#8a7f93;margin-top:10px">On your phone, tap to open the app with the Student ID and Invitation Code filled in.</div>
            </td>
          </tr>` : '';

  const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width,initial-scale=1">
  <meta name="color-scheme" content="light">
  <title>AchieverPlus guardian invitation</title>
</head>
<body style="margin:0;padding:0;background:#f4eef7;font-family:${FONT}">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0">Your invitation code to link ${name} to your AchieverPlus parent account.</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#f4eef7">
    <tr>
      <td align="center" style="padding:32px 16px">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border-radius:16px;overflow:hidden;box-shadow:0 4px 24px rgba(135,29,173,0.10)">
          <tr>
            <td align="center" style="background:${BRAND};background-image:linear-gradient(135deg,#9b2fc4,#6e17a0);padding:28px 24px">
              <div style="font-size:26px;font-weight:800;color:#ffffff;letter-spacing:0.5px">Achiever<span style="color:#ffd6f5">Plus</span></div>
              <div style="font-size:11px;color:#f1dcf8;letter-spacing:2px;text-transform:uppercase;margin-top:6px">Stronger schools &middot; Brighter futures</div>
            </td>
          </tr>

          <tr>
            <td style="padding:32px 32px 8px">
              <h1 style="margin:0 0 12px;font-size:22px;line-height:30px;color:#2b2233;font-weight:700">You&#39;re invited to connect with your child</h1>
              <p style="margin:0;font-size:15px;line-height:24px;color:#5b5363">
                Your school has invited you to link <strong style="color:#2b2233">${name}</strong> to your parent account in AchieverPlus.
              </p>
            </td>
          </tr>

          <tr>
            <td style="padding:20px 32px">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#faf5fc;border:1px solid #ecd9f3;border-radius:12px">
                <tr>
                  <td style="padding:18px 20px 4px">
                    <div style="font-size:12px;color:#8a7f93;text-transform:uppercase;letter-spacing:1px">Student</div>
                    <div style="font-size:16px;color:#2b2233;font-weight:600;margin-top:4px">${name}</div>
                  </td>
                </tr>
                <tr>
                  <td style="padding:14px 20px 4px">${copyBox('Student ID', id)}
                  </td>
                </tr>
                <tr>
                  <td style="padding:14px 20px 4px">${copyBox('Invitation Code', safeCode)}
                  </td>
                </tr>
                <tr>
                  <td align="center" style="padding:10px 20px 18px">
                    <div style="font-size:13px;color:#8a7f93">Single use &middot; Valid for 72 hours<br>Expires ${expiry}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>${openButton}

          <tr>
            <td style="padding:8px 32px">
              <h2 style="margin:0 0 16px;font-size:16px;color:#2b2233;font-weight:700">How to link your child</h2>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${step(1, STEPS[0].replace('AchieverPlus Parent Section', '<strong>AchieverPlus Parent Section</strong>'))}${step(2, STEPS[1].replace(/(Student ID|Invitation Code|Link Student)/g, '<strong>$1</strong>'))}
              </table>
            </td>
          </tr>

          <tr>
            <td style="padding:8px 32px 32px">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff7ed;border-left:4px solid #f59e0b;border-radius:8px">
                <tr>
                  <td style="padding:12px 16px;font-size:13px;line-height:20px;color:#7c4a03">
                    If you don&#39;t recognize this student, please contact the school and do not use this code.
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <tr>
            <td align="center" style="background:#faf5fc;border-top:1px solid #f0e4f5;padding:18px 24px;font-size:12px;line-height:18px;color:#9a8fa3">
              This email was sent by AchieverPlus on behalf of your school.<br>
              Please do not reply to this message.
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;

  const text = [
    "You're invited to connect with your child on AchieverPlus",
    '',
    `Your school has invited you to link ${studentName} to your parent account.`,
    '',
    'Student ID:',
    studentId,
    '',
    'Invitation Code:',
    code,
    '',
    `Single use, valid for 72 hours. Expires ${formatExpiry(expiresAt)}.`,
    '',
    ...(openUrl ? ['Open in AchieverPlus (on your phone, fills in the details for you):', openUrl, ''] : []),
    'How to link your child:',
    ...STEPS.map((line, index) => `${index + 1}. ${line}`),
    '',
    "If you don't recognize this student, contact the school and do not use this code.",
  ].join('\n');

  return { html, text };
}
