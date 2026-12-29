import nodemailer from 'nodemailer'

const descriptions = new Map([
  ['signup', '회원가입'], ['login', '로그인'], ['reset', '비밀번호 재설정'], ['link', '이메일 연결']
])

// Separate credentials from monitoring. A disabled deployment remains Google-only.
export function createEmailDelivery(env = process.env, makeTransport = nodemailer.createTransport) {
  if (env.AI_JUDGE_EMAIL_AUTH !== '1') return null
  const user = env.AI_JUDGE_EMAIL_FROM?.trim()
  const pass = env.AI_JUDGE_EMAIL_APP_PASSWORD?.trim()
  const secret = env.AI_JUDGE_EMAIL_SECRET?.trim()
  if (!user || !/^[\w.+-]+@[\w.-]+\.[a-z]{2,}$/i.test(user) || !pass || !secret || secret.length < 32 || secret === pass) {
    throw new Error('이메일 인증 전용 발신 주소, 앱 비밀번호, 고정 비밀키를 확인해 주세요.')
  }
  const smtp = makeTransport({
    host: 'smtp.gmail.com', port: 465, secure: true, auth: { user, pass },
    tls: { minVersion: 'TLSv1.2', rejectUnauthorized: true },
    connectionTimeout: 5000, greetingTimeout: 5000, socketTimeout: 8000,
    disableFileAccess: true, disableUrlAccess: true, logger: false, debug: false
  })
  return {
    secret,
    async send({ email, purpose, code }) {
      const label = descriptions.get(purpose)
      if (!label || !/^\d{6}$/.test(code) || typeof email !== 'string' ||
          !/^[^\s@<>,;:"\\]+@[\w.-]+\.[a-z]{2,}$/i.test(email) || email.length > 254) {
        throw new Error('이메일 인증 요청을 확인해 주세요.')
      }
      try {
        const result = await smtp.sendMail({
          from: { name: 'Judgefight', address: user }, to: { address: email, name: '' },
          envelope: { from: user, to: [email] },
          subject: '[Judgefight] ' + label + ' 인증번호',
          text: 'Judgefight ' + label + ' 인증번호는 ' + code + '입니다.\n\n10분 안에 입력해 주세요. 다른 사람과 공유하지 마세요.\n직접 요청하지 않으셨다면 이 메일을 무시해 주세요.'
        })
        if (result.accepted?.length !== 1) throw new Error()
      } catch {
        // SMTP errors can include the recipient and server transcript.
        throw new Error('인증번호 전송을 완료하지 못했어요.')
      }
    }
  }
}
