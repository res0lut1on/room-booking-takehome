export interface BookingDraft {
  date: string;
  start: string;
  end: string;
  title?: string;
}

export interface Booking extends BookingDraft {
  id: string;
}

export type BookingIssues = Partial<Record<keyof BookingDraft, string>>;

const openingMinute = 9 * 60;
const closingMinute = 18 * 60;

export function formatLocalDate(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0');
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return year + '-' + month + '-' + day;
}

function parseLocalDate(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(2000, 0, 1, 12);
  date.setFullYear(year, month - 1, day);

  if (year > 0 && formatLocalDate(date) === value) return date;
}

export function addDays(value: string, days: number): string {
  const date = parseLocalDate(value);
  if (!date) throw new RangeError('Некорректная дата');

  date.setDate(date.getDate() + days);
  const year = date.getFullYear();
  return year < 1 || year > 9999 ? value : formatLocalDate(date);
}

function toMinutes(value: string): number | undefined {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(value);
  if (!match) return;

  return Number(match[1]) * 60 + Number(match[2]);
}

export function getBookingIssues(draft: BookingDraft, now = new Date()): BookingIssues {
  const issues: BookingIssues = {};
  const date = parseLocalDate(draft.date);
  const start = toMinutes(draft.start);
  const end = toMinutes(draft.end);

  if (!date) {
    issues.date = 'Выберите корректную дату.';
  } else if (draft.date < formatLocalDate(now)) {
    issues.date = 'Эта дата уже прошла.';
  }

  if (start === undefined) {
    issues.start = 'Укажите время начала в формате ЧЧ:ММ.';
  } else if (start < openingMinute || start > closingMinute) {
    issues.start = 'Доступное время с 09:00 до 18:00.';
  } else if (date && !issues.date) {
    date.setHours(0, start, 0, 0);
    if (date < now) issues.start = 'Это время уже прошло.';
  }

  if (end === undefined) {
    issues.end = 'Укажите время окончания в формате ЧЧ:ММ.';
  } else if (end < openingMinute || end > closingMinute) {
    issues.end = 'Доступное время с 09:00 до 18:00.';
  } else if (start !== undefined && !issues.start) {
    const duration = end - start;

    if (duration <= 0) {
      issues.end = 'Окончание должно быть позже начала.';
    } else if (duration < 30 || duration > 120) {
      issues.end = 'Продолжительность должна быть от 30 минут до 2 часов.';
    }
  }

  return issues;
}

export function findBookingConflict(
  bookings: readonly Booking[],
  draft: BookingDraft,
  excludeId?: string,
): Booking | undefined {
  return bookings.find((booking) => (
    booking.id !== excludeId &&
    booking.date === draft.date &&
    draft.start < booking.end &&
    booking.start < draft.end
  ));
}
