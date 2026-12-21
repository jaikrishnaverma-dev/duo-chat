export async function sendDuoInviteEmail(params: {
  toEmail: string;
  inviterName: string;
  roomName: string;
  roomType: 'direct' | 'group';
  inviteUrl: string;
}): Promise<{ sent: boolean; error?: string }> {
  const mailSecret = process.env.ECO_MAIL_SECRET || '';
  if (!mailSecret) {
    return { sent: false, error: 'Email service secret not configured.' };
  }

  const mailUrl =
    process.env.SPENT_INVITE_MAIL_URL ||
    'https://apptiva.in/backend/api/eco/send_invite_email.php';

  try {
    const res = await fetch(mailUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Eco-Mail-Secret': mailSecret,
      },
      body: JSON.stringify({
        email: params.toEmail,
        inviter_name: params.inviterName,
        room_name: params.roomName,
        room_type: params.roomType,
        invite_url: params.inviteUrl,
      }),
      signal: AbortSignal.timeout(12_000),
    });

    if (!res.ok) {
      const txt = await res.text().catch(() => '');
      return { sent: false, error: `HTTP ${res.status} ${txt.slice(0, 120)}` };
    }
    return { sent: true };
  } catch (err) {
    return {
      sent: false,
      error: err instanceof Error ? err.message : 'Mail request failed',
    };
  }
}
