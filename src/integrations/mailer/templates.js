function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderCtaButton(label, url) {
  const safeLabel = escapeHtml(label);
  const safeUrl = escapeHtml(url);

  return `
    <table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin: 0 auto;">
      <tr>
        <td align="center" style="border-radius: 10px; background-color: #4e88d9;">
          <!--[if mso]>
          <v:roundrect xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w="urn:schemas-microsoft-com:office:word" href="${safeUrl}" style="height:46px;v-text-anchor:middle;width:250px;" arcsize="22%" strokecolor="#4e88d9" fillcolor="#4e88d9">
            <w:anchorlock/>
            <center style="color:#ffffff;font-family:'Segoe UI',Arial,sans-serif;font-size:15px;font-weight:700;">${safeLabel}</center>
          </v:roundrect>
          <![endif]-->
          <!--[if !mso]><!-->
          <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display: inline-block; padding: 13px 28px; font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif; font-size: 15px; font-weight: 700; line-height: 1.2; color: #ffffff; text-decoration: none; border-radius: 10px; background-color: #4e88d9; border: 1px solid #4e88d9;">
            ${safeLabel} &rarr;
          </a>
          <!--<![endif]-->
        </td>
      </tr>
    </table>
  `;
}

function renderOtpBlock(otp, expiresMinutes) {
  const safeOtp = escapeHtml(otp);
  const safeMinutes = escapeHtml(expiresMinutes);

  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin: 22px 0; background-color: #f7f9fc; border: 1px solid #d6e4ff; border-radius: 12px;">
      <tr>
        <td align="center" style="padding: 20px 16px;">
          <div style="font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif; font-size: 12px; font-weight: 700; letter-spacing: 0.8px; text-transform: uppercase; color: #4e88d9; margin-bottom: 8px;">
            Mã xác nhận của bạn
          </div>
          <div style="font-family: 'SFMono-Regular', Consolas, 'Liberation Mono', Menlo, monospace; font-size: 32px; font-weight: 800; letter-spacing: 8px; line-height: 1.2; color: #172b4d; padding: 4px 8px; display: inline-block;">
            ${safeOtp}
          </div>
          <div style="font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif; font-size: 13px; color: #5e6c84; margin-top: 8px;">
            Có hiệu lực trong <strong style="color: #172b4d;">${safeMinutes} phút</strong>
          </div>
        </td>
      </tr>
    </table>
  `;
}

function buildNaviLearnEmailHtml({
  preheader,
  badgeText,
  title,
  fullName,
  introText,
  otp,
  expiresMinutes,
  ctaLabel,
  ctaUrl,
  securityNote,
}) {
  const safePreheader = escapeHtml(preheader);
  const safeBadge = escapeHtml(badgeText);
  const safeTitle = escapeHtml(title);
  const safeName = escapeHtml(fullName || 'bạn');
  const safeIntro = escapeHtml(introText);
  const safeCtaUrl = escapeHtml(ctaUrl);
  const safeSecurityNote = escapeHtml(securityNote);

  const otpMarkup = otp ? renderOtpBlock(otp, expiresMinutes) : '';
  const ctaMarkup = ctaUrl && ctaLabel ? renderCtaButton(ctaLabel, ctaUrl) : '';

  return `<!DOCTYPE html>
<html lang="vi" xmlns="http://www.w3.org/1999/xhtml" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="X-UA-Compatible" content="IE=edge" />
  <meta name="x-apple-disable-message-reformatting" content="yes" />
  <title>${safeTitle}</title>
  <!--[if mso]>
  <noscript>
    <xml>
      <o:OfficeDocumentSettings>
        <o:AllowPNG/>
        <o:PixelsPerInch>96</o:PixelsPerInch>
      </o:OfficeDocumentSettings>
    </xml>
  </noscript>
  <![endif]-->
  <style type="text/css">
    body, table, td, a { -webkit-text-size-adjust: 100%; -ms-text-size-adjust: 100%; }
    table, td { mso-table-lspace: 0pt; mso-table-rspace: 0pt; }
    @media only screen and (max-width: 600px) {
      .email-container { width: 100% !important; max-width: 100% !important; }
      .content-pad { padding: 24px 20px !important; }
      .header-pad { padding: 18px 20px !important; }
    }
  </style>
</head>
<body style="margin: 0; padding: 0; background-color: #f7f9fc; font-family: 'Segoe UI', -apple-system, BlinkMacSystemFont, Roboto, Helvetica, Arial, sans-serif; color: #172b4d;">
  <div style="display: none; font-size: 1px; line-height: 1px; max-height: 0px; max-width: 0px; opacity: 0; overflow: hidden; mso-hide: all;">
    ${safePreheader}
  </div>

  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color: #f7f9fc;">
    <tr>
      <td align="center" style="padding: 32px 12px;">
        <!--[if mso]>
        <table role="presentation" align="center" border="0" cellspacing="0" cellpadding="0" width="560">
        <tr>
        <td>
        <![endif]-->
        <table role="presentation" class="email-container" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width: 560px; background-color: #ffffff; border: 1px solid #e3ebf6; border-radius: 16px; overflow: hidden; box-shadow: 0 6px 20px rgba(23, 43, 77, 0.05);">
          <!-- Brand Header -->
          <tr>
            <td class="header-pad" style="padding: 20px 28px; background-color: #ffffff; border-bottom: 1px solid #eef3fb;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td align="left" valign="middle">
                    <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                      <tr>
                        <td align="center" valign="middle" width="36" height="36" style="width: 36px; height: 36px; background-color: #4e88d9; border-radius: 10px; color: #ffffff; font-family: 'Segoe UI', Arial, sans-serif; font-size: 17px; font-weight: 800; line-height: 36px;">
                          N
                        </td>
                        <td valign="middle" style="padding-left: 11px;">
                          <div style="font-size: 17px; font-weight: 800; color: #172b4d; line-height: 1.2;">NaviLearn</div>
                          <div style="font-size: 12px; color: #5e6c84; line-height: 1.3;">Học thông minh &bull; Tiến xa hơn</div>
                        </td>
                      </tr>
                    </table>
                  </td>
                  <td align="right" valign="middle">
                    <span style="display: inline-block; padding: 4px 10px; background-color: #eaf2ff; color: #2f68c5; font-size: 11px; font-weight: 700; border-radius: 999px;">
                      ${safeBadge}
                    </span>
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Main Body -->
          <tr>
            <td class="content-pad" style="padding: 28px 28px 24px 28px;">
              <h1 style="margin: 0 0 16px 0; font-size: 21px; font-weight: 800; line-height: 1.35; color: #172b4d;">
                ${safeTitle}
              </h1>
              <p style="margin: 0 0 12px 0; font-size: 15px; line-height: 1.6; color: #172b4d;">
                Xin chào <strong>${safeName}</strong>,
              </p>
              <p style="margin: 0 0 16px 0; font-size: 15px; line-height: 1.65; color: #42526e;">
                ${safeIntro}
              </p>

              ${otpMarkup}

              ${ctaMarkup ? `<div style="padding: 6px 0 16px 0;">${ctaMarkup}</div>` : ''}

              ${
                safeCtaUrl
                  ? `
              <p style="margin: 8px 0 0 0; font-size: 12px; line-height: 1.6; color: #5e6c84; text-align: center; word-break: break-all;">
                Nếu nút bấm không hoạt động, hãy sao chép liên kết sau vào trình duyệt:<br />
                <a href="${safeCtaUrl}" target="_blank" rel="noopener noreferrer" style="color: #4e88d9; text-decoration: underline;">${safeCtaUrl}</a>
              </p>
              `
                  : ''
              }

              <!-- Security Notice -->
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top: 22px; background-color: #f7f9fc; border-left: 4px solid #4e88d9; border-radius: 8px;">
                <tr>
                  <td style="padding: 12px 14px; font-size: 13px; line-height: 1.55; color: #42526e;">
                    <strong style="color: #172b4d;">Lưu ý bảo mật:</strong> ${safeSecurityNote}
                  </td>
                </tr>
              </table>
            </td>
          </tr>

          <!-- Footer -->
          <tr>
            <td style="padding: 16px 28px 22px 28px; background-color: #f7f9fc; border-top: 1px solid #eef3fb; text-align: center;">
              <p style="margin: 0 0 4px 0; font-size: 12px; font-weight: 600; color: #5e6c84;">
                &copy; 2026 NaviLearn &bull; Nền tảng học tập thông minh
              </p>
              <p style="margin: 0; font-size: 11px; line-height: 1.5; color: #7a869a;">
                Đây là email tự động từ hệ thống NaviLearn. Vui lòng không trả lời trực tiếp email này.
              </p>
            </td>
          </tr>
        </table>
        <!--[if mso]>
        </td>
        </tr>
        </table>
        <![endif]-->
      </td>
    </tr>
  </table>
</body>
</html>`;
}

function buildOtpVerificationEmail({ fullName, otp, expiresMinutes, verifyUrl, isReset = false }) {
  const badgeText = isReset ? 'Bảo mật' : 'Xác minh email';
  const title = isReset
    ? 'Xác nhận đặt lại mật khẩu'
    : 'Xác nhận email tài khoản NaviLearn';
  const preheader = isReset
    ? `Mã đặt lại mật khẩu NaviLearn của bạn là ${otp} (hiệu lực ${expiresMinutes} phút).`
    : `Mã xác minh email NaviLearn của bạn là ${otp} (hiệu lực ${expiresMinutes} phút).`;
  const introText = isReset
    ? 'Chúng tôi nhận được yêu cầu đặt lại mật khẩu cho tài khoản NaviLearn của bạn. Vui lòng nhập mã OTP bên dưới để tiếp tục:'
    : 'Cảm ơn bạn đã đăng ký tài khoản NaviLearn. Hãy nhập mã OTP 6 chữ số bên dưới hoặc nhấn nút xác nhận để hoàn tất kích hoạt tài khoản:';
  const ctaLabel = isReset ? 'Tiếp tục đặt lại mật khẩu' : 'Xác nhận email ngay';
  const securityNote =
    'Không chia sẻ mã xác nhận này với bất kỳ ai. Nếu bạn không thực hiện yêu cầu này, bạn có thể yên tâm bỏ qua email này.';

  const html = buildNaviLearnEmailHtml({
    preheader,
    badgeText,
    title,
    fullName,
    introText,
    otp,
    expiresMinutes,
    ctaLabel,
    ctaUrl: verifyUrl,
    securityNote,
  });

  return { html, attachments: [] };
}

function buildResetLinkEmail({ fullName, link, minutes }) {
  const html = buildNaviLearnEmailHtml({
    preheader: `Liên kết đặt lại mật khẩu NaviLearn (hiệu lực ${minutes} phút).`,
    badgeText: 'Khôi phục mật khẩu',
    title: 'Đặt lại mật khẩu tài khoản',
    fullName,
    introText: `Quản trị viên đã gửi cho bạn liên kết đặt lại mật khẩu tài khoản NaviLearn. Liên kết này có hiệu lực trong ${minutes} phút.`,
    otp: null,
    expiresMinutes: minutes,
    ctaLabel: 'Đặt lại mật khẩu',
    ctaUrl: link,
    securityNote:
      'Liên kết chỉ sử dụng một lần và sẽ tự động hết hạn. Nếu bạn không yêu cầu thay đổi mật khẩu, hãy bỏ qua email này.',
  });

  return { html, attachments: [] };
}

module.exports = {
  escapeHtml,
  buildNaviLearnEmailHtml,
  buildOtpVerificationEmail,
  buildResetLinkEmail,
};
