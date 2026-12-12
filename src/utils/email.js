import nodemailer from 'nodemailer';
import logger from './logger.js';
import { AppError } from './customError.js';

const emailLogger = logger.child({ layer: 'util', module: 'email' });

export const transporter = nodemailer.createTransport({
  host: process.env.SMTP_HOST,
  port: Number(process.env.SMTP_PORT) || 587,
  secure: Number(process.env.SMTP_PORT) === 465,
  auth: {
    user: process.env.SMTP_USER,
    pass: process.env.SMTP_PASS,
  },
});

export const sendPasswordResetEmail = async ({
  to,
  name,
  resetUrl,
  expiresInMinutes = Number(process.env.RESET_TOKEN_EXPIRES_MINUTES) || 15,
}) => {
  const from = process.env.MAIL_FROM || process.env.SMTP_USER;
  if (!from) {
    emailLogger.error('Email sender is not configured on the server');
    throw new AppError('Email sender is not configured on the server', 500);
  }

  try {
    await transporter.sendMail({
      from,
      to,
      subject: 'Reset your Shatably password',
      text: [
        `Hi ${name || 'there'},`,
        '',
        'We received a request to reset your Shatably password.',
        `Reset your password using this link (valid for ${expiresInMinutes} minutes): ${resetUrl}`,
        '',
        'If you did not request this, you can safely ignore this email.',
      ].join('\n'),
      html: `
        <div style="font-family: Arial, sans-serif; line-height: 1.6; color: #222;">
          <p>Hi ${name || 'there'},</p>
          <p>We received a request to reset your Shatably password.</p>
          <p>
            <a href="${resetUrl}" style="display:inline-block;padding:10px 18px;background:#111827;color:#ffffff;text-decoration:none;border-radius:6px;">
              Reset Password
            </a>
          </p>
          <p>Or copy and paste this link into your browser (valid for ${expiresInMinutes} minutes):</p>
          <p><a href="${resetUrl}">${resetUrl}</a></p>
          <p>If you did not request this, you can safely ignore this email.</p>
        </div>
      `,
    });
  } catch (err) {
    const recipientDomain =
      typeof to === 'string' && to.includes('@') ? to.split('@')[1] : undefined;
    emailLogger.error(
      {
        err,
        code: err?.code,
        responseCode: err?.responseCode,
        command: err?.command,
        smtpHost: process.env.SMTP_HOST,
        smtpPort: Number(process.env.SMTP_PORT) || 587,
        recipientDomain,
      },
      'Failed to send password reset email'
    );
    throw new AppError('Failed to send password reset email. Please try again later.', 500);
  }
};