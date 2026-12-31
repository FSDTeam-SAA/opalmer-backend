import { disconnectUser } from '../services/realtime.service';
import crypto from 'node:crypto';
import { User } from '../models/user.model';
import AppError from '../errors/AppError';
import catchAsync from '../utils/catchAsync';
import sendEmail from '../utils/sendEmail';

const digest = (code: string) => crypto.createHash('sha256').update(code).digest('hex');
const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
// Emails are stored as they were typed when the account was made (or imported),
// so the match ignores upper/lower case.
const byEmail = (email: string) => ({ email: { $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } });
const readIdentifier = (body: any) => String(body.email ?? body.Id ?? '').trim();

/**
 * One email address can belong to several accounts (for example a teacher who
 * is also a parent). Each gets its own code, labelled with its ID, so the
 * right password is changed.
 */
export const forgotPassword = catchAsync(async (req, res) => {
  const identifier = readIdentifier(req.body);
  if (!identifier || identifier.length > 200) throw new AppError(400, 'Email or ID is required');
  const users: any[] = await User.find({ $or: [{ Id: identifier }, byEmail(identifier)] }).limit(10);
  const active = users.filter((user) => user.email && user.isActive !== false && (!user.state || user.state === 'active'));
  const exact = active.filter((user) => user.Id === identifier);
  const targets = exact.length ? exact : active;
  if (targets.length) {
    const rows: string[] = [];
    for (const user of targets) {
      const code = crypto.randomInt(10000000, 100000000).toString();
      await User.updateOne({ _id: user._id }, { password_reset_token: digest(code), passwordResetExpires: new Date(Date.now() + 15 * 60_000) });
      rows.push(`<p>${escapeHtml(user.username ?? '')} (${escapeHtml(user.type ?? user.role ?? 'account')}, ID ${escapeHtml(String(user.Id))}): <strong>${code}</strong></p>`);
    }
    try {
      await sendEmail({
        to: targets[0].email, subject: 'AchieverPlus password reset',
        html: `<p>Your password reset ${rows.length > 1 ? 'codes are below. Use the code of the account you want to open' : 'code'}:</p>${rows.join('')}<p>It expires in 15 minutes. If you did not request this, ignore this email.</p>`,
      });
    } catch (error: any) {
      // The reply stays identical to avoid revealing accounts, but the failure
      // is logged so an email problem does not go unnoticed.
      console.error(`Password reset email could not be sent: ${error?.code ?? 'unknown error'}`);
    }
  }
  res.json({ success: true, message: 'If that account has an email address, a reset code has been sent.' });
});

export const resetPassword = catchAsync(async (req, res) => {
  const identifier = readIdentifier(req.body);
  const password = String(req.body.newPassword ?? '');
  const code = String(req.body.code ?? '').trim();
  if (password.length < 8 || password.length > 128) throw new AppError(400, 'Use a password between 8 and 128 characters');
  if (!identifier || !/^\d{8}$/.test(code)) throw new AppError(400, 'Invalid or expired reset code');
  const user = await User.findOneAndUpdate(
    { $or: [{ Id: identifier }, byEmail(identifier)], password_reset_token: digest(code), passwordResetExpires: { $gt: new Date() } },
    { $unset: { password_reset_token: '', passwordResetExpires: '' }, $inc: { tokenVersion: 1 } },
    { new: true },
  );
  if (!user) throw new AppError(400, 'Invalid or expired reset code');
  user.password = password;
  await user.save();
  disconnectUser(String(user._id));
  res.json({ success: true, message: 'Password reset. Sign in with your new password.' });
});
