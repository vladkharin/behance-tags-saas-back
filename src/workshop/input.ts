import { BadRequestException } from '@nestjs/common';
import { isUUID } from 'class-validator';
import { WORKSHOP } from '../billings/workshop';

const fields = ['requestId', 'caseName', 'tool', 'content'];
function unacceptable(char: string): boolean {
  const cp = char.codePointAt(0)!;
  // Preserve tabs and line breaks in the raw text. PostgreSQL rejects
  // NUL and unpaired surrogates, which must not reach the database.
  return (
    (cp < 32 && cp !== 9 && cp !== 10 && cp !== 13) ||
    (cp >= 127 && cp <= 159) ||
    (cp >= 0xd800 && cp <= 0xdfff)
  );
}
function invalid(): never {
  throw new BadRequestException(
    'Проверьте название кейса, инструмент и текст версии.',
  );
}

function text(value: unknown, limit: number): string {
  if (typeof value !== 'string' || value.length > limit * 2 || !value.trim())
    invalid();
  const characters = Array.from(value);
  if (characters.length > limit || characters.some(unacceptable)) invalid();
  return value;
}

export function parseVersion(raw: unknown) {
  // Avoid the application's implicit DTO conversion (e.g. number -> string)
  // and do not silently accept identity, price or access fields in a save.
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const body = raw as Record<string, unknown>;
  if (
    Object.keys(body).length !== fields.length ||
    !fields.every((k) => Object.hasOwn(body, k))
  )
    invalid();
  const { requestId, tool } = body;
  if (
    typeof requestId !== 'string' ||
    !isUUID(requestId) ||
    typeof tool !== 'string' ||
    !WORKSHOP.tools.includes(tool)
  )
    invalid();
  const caseName = text(body.caseName, 80);
  if (/[\r\n\t\u2028\u2029]/u.test(caseName)) invalid();
  return {
    requestId: requestId.toLowerCase(),
    caseName: caseName.trim(),
    tool,
    content: text(body.content, 12000),
  };
}
