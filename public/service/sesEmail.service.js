import { SESClient, SendEmailCommand } from "@aws-sdk/client-ses";
import dotenv from "dotenv";
dotenv.config();

const ses = new SESClient({
  region: "ap-south-1",
  credentials: {
    accessKeyId: process.env.AWS_SES_ACCESS_KEY,
    secretAccessKey: process.env.AWS_SES_SECRET_KEY,
  },
});

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}

function maskEmail(email) {
  const [user, domain] = email.split("@");
  if (user.length <= 2) return `**@${domain}`;
  return `${user[0]}${"*".repeat(user.length - 2)}${user.slice(-1)}@${domain}`;
}

export async function sendOtpEmail(email, otp, expiresAt = null) {
  const maskedEmail = maskEmail(email);
  const expiryText = expiresAt
    ? `This OTP is valid until <b>${expiresAt}</b>.`
    : `This OTP is valid for <b>10 minutes</b>.`;

  const params = {
    Source: "Dwarkesh Motor Driving School <info@dwarkeshdrivingschool.com>",
    Destination: {
      ToAddresses: [email]
    },
    Message: {
      Subject: {
        Data: "Verify your email – OTP Code"
      },
      Body: {
        Html: {
          Charset: "UTF-8",
          Data: `
            <!DOCTYPE html>
            <html>
            <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            </head>

            <body style="margin:0; padding:0; background:#f4f6f8; font-family:Arial, sans-serif;">

            <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f8; padding:20px;">
            <tr>
            <td align="center">

            <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px; background:#ffffff; border-radius:10px; box-shadow:0 4px 15px rgba(0,0,0,0.08); overflow:hidden;">

            <!-- HEADER -->
            <tr>
            <td style="background:#1a73e8; padding:16px 20px; text-align:center;">
            <h1 style="margin:0; font-size:20px; color:#ffffff;">
                Dwarkesh Motor Driving School
            </h1>
            </td>
            </tr>

            <!-- BODY -->
            <tr>
            <td style="padding:24px 24px 10px 24px; color:#333;">
            <p style="margin-top:0;">Hello,</p>

            <p>
                We received a request to verify the email address
                <b>${maskedEmail}</b> on
                <b>dwarkeshdrivingschool.com</b>.
            </p>

            <p style="margin-bottom:16px;">
                Please use the following One-Time Password (OTP) to continue:
            </p>

            <!-- OTP BOX -->
            <div style="text-align:center; margin:20px 0;">
                <span style="
                display:inline-block;
                background:#f1f5ff;
                border:1px dashed #1a73e8;
                padding:14px 26px;
                font-size:26px;
                letter-spacing:6px;
                font-weight:bold;
                color:#1a73e8;
                border-radius:8px;
                ">
                ${otp}
                </span>
            </div>

            <p style="font-size:14px; color:#555;">
                ${expiryText}
            </p>
            </td>
            </tr>

            <!-- FOOTER -->
            <tr>
            <td style="padding:16px 24px; font-size:12px; color:#777; border-top:1px solid #eee;">

            <p style="margin:0;">
                If you did not request this verification, please ignore this email.
            </p>

            <p style="margin:10px 0 0 0;">
                Need help? Contact us:
                <br>
                📧 <a href="mailto:info@dwarkeshdrivingschool.com"
                    style="color:#1a73e8; text-decoration:none;">
                    info@dwarkeshdrivingschool.com
                </a>
                &nbsp;|&nbsp;
                📞 +91 9924116122
            </p>

            <p style="margin:10px 0 0 0; color:#999;">
                © ${new Date().getFullYear()} Dwarkesh Motor Driving School
            </p>

            </td>
            </tr>

            </table>

            <!-- TRUST FOOTER -->
            <p style="margin-top:14px; font-size:12px; color:#999;">
            This email was sent securely from dwarkeshdrivingschool.com
            </p>

            </td>
            </tr>
            </table>

            </body>
            </html>
        `
        }
      }
    }
  };

  return ses.send(new SendEmailCommand(params));
}

// Sign-in code for the mobile app. The app is a neutral brand (not the
// school's), so this email names only the app. APP_BRAND_NAME sets the name;
// APP_OTP_FROM the sender, which must be an SES-verified address.
export async function sendAppOtpEmail(email, otp) {
  const brand = escapeHtml(process.env.APP_BRAND_NAME || "Book My Drive");
  const from = process.env.APP_OTP_FROM || `${process.env.APP_BRAND_NAME || "Book My Drive"} <info@dwarkeshdrivingschool.com>`;
  const html = `<!DOCTYPE html>
<html><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head>
<body style="margin:0;padding:0;background:#f4f6f8;font-family:Arial,sans-serif;">
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f8;padding:20px;"><tr><td align="center">
<table width="100%" cellpadding="0" cellspacing="0" style="max-width:480px;background:#ffffff;border-radius:10px;overflow:hidden;">
<tr><td style="background:#111827;padding:16px 20px;text-align:center;"><h1 style="margin:0;font-size:20px;color:#ffffff;">${brand}</h1></td></tr>
<tr><td style="padding:24px;color:#333;">
<p style="margin-top:0;">Your sign-in code for <b>${escapeHtml(maskEmail(email))}</b>:</p>
<div style="text-align:center;margin:20px 0;"><span style="display:inline-block;background:#f3f4f6;border:1px dashed #111827;padding:14px 26px;font-size:28px;letter-spacing:8px;font-weight:bold;color:#111827;border-radius:8px;">${escapeHtml(otp)}</span></div>
<p style="font-size:14px;color:#555;">It works for <b>10 minutes</b>. Never share this code with anyone.</p>
<p style="font-size:12px;color:#777;margin-bottom:0;">If you didn't ask for this code, you can ignore this email.</p>
</td></tr></table></td></tr></table></body></html>`;
  return ses.send(new SendEmailCommand({
    Source: from,
    Destination: { ToAddresses: [email] },
    Message: {
      Subject: { Data: `${otp} is your ${process.env.APP_BRAND_NAME || "Book My Drive"} code` },
      Body: {
        Html: { Charset: "UTF-8", Data: html },
        Text: { Charset: "UTF-8", Data: `Your sign-in code is ${otp}. It works for 10 minutes. Never share it.` },
      },
    },
  }));
}

function buildCredentialsEmailHtml({ introHtml, bookingId }) {
  return `
            <!DOCTYPE html>
            <html>
            <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            </head>

            <body style="margin:0; padding:0; background:#f4f6f8; font-family:Arial, sans-serif;">

            <table width="100%" cellpadding="0" cellspacing="0" style="background:#f4f6f8; padding:20px;">
            <tr>
            <td align="center">

            <table width="100%" cellpadding="0" cellspacing="0" style="max-width:520px; background:#ffffff; border-radius:10px; box-shadow:0 4px 15px rgba(0,0,0,0.08); overflow:hidden;">

            <!-- HEADER -->
            <tr>
            <td style="background:#1a73e8; padding:16px 20px; text-align:center;">
            <h1 style="margin:0; font-size:20px; color:#ffffff;">
                Dwarkesh Motor Driving School
            </h1>
            </td>
            </tr>

            <!-- BODY -->
            <tr>
            <td style="padding:24px 24px 10px 24px; color:#333;">
            ${introHtml}

            <!-- CREDENTIALS BOX -->
            <div style="background:#f1f5ff; border:1px dashed #1a73e8; border-radius:8px; padding:16px 20px; margin:20px 0;">
                <p style="margin:0 0 8px 0; font-size:14px; color:#555;">Your app login</p>
                <p style="margin:0; font-size:15px;">Username: your Booking ID – <b>${escapeHtml(bookingId)}</b></p>
                <p style="margin:6px 0 0 0; font-size:15px;">Password: your registered mobile number (the one you gave us at registration)</p>
            </div>

            <p>Download the app to get started:</p>
            <p style="margin:0 0 16px 0;">
                📱 <a href="https://play.google.com/store/apps/details?id=com.bookmydrive.app" style="color:#1a73e8; text-decoration:none;">Android – Google Play</a>
                <br>
                📱 <a href="https://apps.apple.com/gb/app/book-my-drive/id6795655402" style="color:#1a73e8; text-decoration:none;">iPhone – App Store</a>
            </p>
            </td>
            </tr>

            <!-- FOOTER -->
            <tr>
            <td style="padding:16px 24px; font-size:12px; color:#777; border-top:1px solid #eee;">

            <p style="margin:10px 0 0 0;">
                Need help? Contact us:
                <br>
                📧 <a href="mailto:info@dwarkeshdrivingschool.com"
                    style="color:#1a73e8; text-decoration:none;">
                    info@dwarkeshdrivingschool.com
                </a>
                &nbsp;|&nbsp;
                📞 +91 9924116122
            </p>

            <p style="margin:10px 0 0 0; color:#999;">
                © ${new Date().getFullYear()} Dwarkesh Motor Driving School
            </p>

            </td>
            </tr>

            </table>

            <!-- TRUST FOOTER -->
            <p style="margin-top:14px; font-size:12px; color:#999;">
            This email was sent securely from dwarkeshdrivingschool.com
            </p>

            </td>
            </tr>
            </table>

            </body>
            </html>
        `;
}

function sendCredentialsEmail(email, subject, introHtml, bookingId) {
  const params = {
    Source: "Dwarkesh Motor Driving School <info@dwarkeshdrivingschool.com>",
    Destination: {
      ToAddresses: [email]
    },
    Message: {
      Subject: { Data: subject },
      Body: {
        Html: {
          Charset: "UTF-8",
          Data: buildCredentialsEmailHtml({ introHtml, bookingId })
        }
      }
    }
  };

  return ses.send(new SendEmailCommand(params));
}

export async function sendWelcomeCredentialsEmail(email, { bookingId, customerName }) {
  const introHtml = `
            <p style="margin-top:0;">Hi ${customerName ? escapeHtml(customerName) : "there"},</p>
            <p>
                Thanks for registering with us! You can now track your lessons, course progress,
                fees and more on the <b>Book My Drive</b> app.
            </p>`;

  return sendCredentialsEmail(
    email,
    "Welcome to Dwarkesh Motor Driving School – Your App Login",
    introHtml,
    bookingId
  );
}

export async function sendAppLaunchAnnouncementEmail(email, { bookingId, customerName }) {
  const introHtml = `
            <p style="margin-top:0;">Hi ${customerName ? escapeHtml(customerName) : "there"},</p>
            <p>
                We've launched a new app — <b>Book My Drive</b>! You can now track everything about
                your course — upcoming lessons, progress, fees and more — right from your phone.
            </p>`;

  return sendCredentialsEmail(
    email,
    "We've Launched Our App – Track Your Course on Book My Drive",
    introHtml,
    bookingId
  );
}
