import {
  type Booking,
  type BookingDraft,
  type BookingIssues,
  findBookingConflict,
  getBookingIssues,
} from './bookings';

const storageKey = 'room-booking-takehome.bookings.v1';

type BookingStorage = Pick<Storage, 'getItem' | 'setItem'>;

interface BookingApiOptions {
  storage?: BookingStorage;
  delayMs?: number;
  now?: () => Date;
  nextId?: () => string;
}

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    public readonly issues?: BookingIssues,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

function normalizeDraft({ date, start, end, title }: BookingDraft): BookingDraft {
  const cleanTitle = title?.trim();
  return cleanTitle ? { date, start, end, title: cleanTitle } : { date, start, end };
}

export function createBookingApi({
  storage,
  delayMs = 180,
  now = () => new Date(),
  nextId = () => globalThis.crypto.randomUUID(),
}: BookingApiOptions = {}) {
  const getStorage = () => storage ?? globalThis.localStorage;

  function readBookings(): Booking[] {
    const saved = getStorage().getItem(storageKey);
    return saved ? JSON.parse(saved) as Booking[] : [];
  }

  function writeBookings(bookings: Booking[]) {
    getStorage().setItem(storageKey, JSON.stringify(bookings));
  }

  function waitForResponse(): Promise<void> {
    return delayMs > 0
      ? new Promise((resolve) => setTimeout(resolve, delayMs))
      : Promise.resolve();
  }

  async function mutate<T>(operation: () => T): Promise<T> {
    await waitForResponse();

    // Same-origin tabs share the storage key. Lock validation and write together.
    const locks = globalThis.navigator?.locks;
    return locks ? locks.request(storageKey, operation) : operation();
  }

  function validate(bookings: Booking[], draft: BookingDraft, excludeId?: string) {
    const issues = getBookingIssues(draft, now());

    if (Object.keys(issues).length > 0) {
      throw new ApiError(400, 'Проверьте параметры бронирования.', issues);
    }

    if (findBookingConflict(bookings, draft, excludeId)) {
      throw new ApiError(409, 'Это время уже занято. Выберите другой интервал.');
    }
  }

  function create(draft: BookingDraft): Promise<Booking> {
    const fields = normalizeDraft(draft);

    return mutate(() => {
      const bookings = readBookings();
      validate(bookings, fields);
      const booking = { id: nextId(), ...fields };
      writeBookings([...bookings, booking]);
      return booking;
    });
  }

  return {
    async list(date: string): Promise<Booking[]> {
      await waitForResponse();
      return readBookings()
        .filter((booking) => booking.date === date)
        .sort((left, right) => left.start.localeCompare(right.start));
    },

    create,

    update(id: string, patch: Partial<BookingDraft>): Promise<Booking> {
      const fields = { ...patch };

      return mutate(() => {
        const bookings = readBookings();
        const previous = bookings.find((booking) => booking.id === id);
        if (!previous) throw new ApiError(404, 'Бронирование не найдено.');

        const draft = normalizeDraft({ ...previous, ...fields });
        validate(bookings, draft, id);
        const updated = { id, ...draft };
        writeBookings(bookings.map((booking) => booking.id === id ? updated : booking));
        return updated;
      });
    },

    remove(id: string): Promise<void> {
      return mutate(() => {
        const bookings = readBookings();
        const remaining = bookings.filter((booking) => booking.id !== id);
        if (remaining.length === bookings.length) {
          throw new ApiError(404, 'Бронирование не найдено.');
        }

        writeBookings(remaining);
      });
    },

    simulateConcurrentBooking(draft: BookingDraft): Promise<Booking> {
      return create({ ...draft, title: 'Параллельное бронирование' });
    },
  };
}

export const bookingApi = createBookingApi();
