/** 本包使用的 Nodemailer 窄接口；上游不自带 TypeScript 声明。 */
declare module "nodemailer" {
  type Transport = {
    verify(): Promise<true>;
    sendMail(message: { from: string; to: string; subject: string; text: string; messageId: string; inReplyTo?: string; references?: string[]; headers?: Record<string, string> }): Promise<{ accepted?: unknown[]; rejected?: unknown[] }>;
    close(): void;
  };
  const nodemailer: { createTransport(options: { host: string; port: number; secure: boolean; requireTLS: boolean; auth: { user: string; pass: string }; logger: false; debug: false; connectionTimeout: number; socketTimeout: number }): Transport };
  export default nodemailer;
}
