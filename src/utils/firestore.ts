import { Timestamp } from 'firebase-admin/firestore';

export function timestampToIso(value: Timestamp | Date | null | undefined): string | null {
  if (!value) {
    return null;
  }

  if (value instanceof Date) {
    return value.toISOString();
  }

  if (typeof value.toDate === 'function') {
    return value.toDate().toISOString();
  }

  return null;
}

export function compareMessagePosition(
  aTimestamp: Timestamp,
  aMessageId: string,
  bTimestamp: Timestamp,
  bMessageId: string,
): number {
  if (aTimestamp.seconds !== bTimestamp.seconds) {
    return aTimestamp.seconds - bTimestamp.seconds;
  }

  if (aTimestamp.nanoseconds !== bTimestamp.nanoseconds) {
    return aTimestamp.nanoseconds - bTimestamp.nanoseconds;
  }

  if (aMessageId < bMessageId) {
    return -1;
  }

  if (aMessageId > bMessageId) {
    return 1;
  }

  return 0;
}
