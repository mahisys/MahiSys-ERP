import { ArgumentsHost, Catch, ExceptionFilter, HttpException, HttpStatus } from '@nestjs/common';
import { ZodError } from 'zod';
import { Prisma } from '@mahisys/db';

/** A business-rule violation with a plain-language message and an optional field to fix. */
export class DomainError extends Error {
  constructor(public readonly code: string, message: string, public readonly field?: string, public readonly status = 422) {
    super(message);
  }
}

export const fail = (code: string, message: string, field?: string): never => {
  throw new DomainError(code, message, field);
};

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  catch(e: any, host: ArgumentsHost) {
    const res = host.switchToHttp().getResponse();
    if (e instanceof DomainError) {
      return res.status(e.status).json({ error: e.code, message: e.message, field: e.field });
    }
    if (e instanceof ZodError) {
      return res.status(400).json({ error: 'validation', message: 'Some fields are invalid', issues: e.issues });
    }
    if (e instanceof HttpException) {
      const body = e.getResponse();
      return res.status(e.getStatus()).json(typeof body === 'string' ? { error: 'http', message: body } : body);
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
      return res.status(409).json({ error: 'duplicate', message: 'A record with these values already exists', target: e.meta?.target });
    }
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
      return res.status(404).json({ error: 'not_found', message: 'Record not found' });
    }
    // DB invariant violations (balanced voucher, locked period, immutable rows)
    const msg: string = e?.message ?? '';
    if (/not balanced|is locked|immutable|append-only|cannot be deleted/.test(msg)) {
      return res.status(422).json({ error: 'invariant', message: msg.split('\n').pop() });
    }
    // eslint-disable-next-line no-console
    console.error(JSON.stringify({ level: 'error', msg: e?.message, stack: e?.stack }));
    return res.status(HttpStatus.INTERNAL_SERVER_ERROR).json({ error: 'internal', message: 'Something went wrong' });
  }
}
