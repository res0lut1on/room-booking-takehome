import { describe, expect, it } from 'vitest';
import { ApiError, createBookingApi } from '../src/booking-api';
import { addDays, findBookingConflict, formatLocalDate, getBookingIssues } from '../src/bookings';

const date = '2027-01-15';
const morning = new Date(2027, 0, 15, 8);
const draft = { date, start: '10:00', end: '11:00', title: 'Planning' };

function setup() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  };
  let clock = morning;
  let id = 0;
  const options = { storage, delayMs: 0, now: () => clock, nextId: () => String(++id) };

  return {
    api: createBookingApi(options),
    newClient: () => createBookingApi(options),
    setClock: (time: Date) => { clock = time; },
  };
}

describe('booking rules', () => {
  it('uses local calendar dates across month, leap day and year boundaries', () => {
    expect(formatLocalDate(morning)).toBe(date);
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2027-12-31', 1)).toBe('2028-01-01');
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('0001-01-01', -1)).toBe('0001-01-01');
    expect(addDays('9999-12-31', 1)).toBe('9999-12-31');
    expect(() => addDays('2027-02-29', 1)).toThrow(RangeError);
  });

  it.each([
    ['09:00', '09:30'],
    ['16:00', '18:00'],
    ['09:07', '09:37'],
  ])('accepts a valid %s–%s interval', (start, end) => {
    expect(getBookingIssues({ date, start, end }, morning)).toEqual({});
  });

  it.each([
    ['08:59', '09:30', 'start'],
    ['17:29', '18:01', 'end'],
    ['09:00', '09:29', 'end'],
    ['09:00', '11:01', 'end'],
    ['10:00', '10:00', 'end'],
    ['10:00', '09:30', 'end'],
    ['9:00', '10:00', 'start'],
    ['09:00', '10:60', 'end'],
  ])('rejects invalid %s–%s with a %s issue', (start, end, field) => {
    expect(getBookingIssues({ date, start, end }, morning)).toHaveProperty(field);
  });

  it('rejects past starts on the same day and allows a start exactly at the injected clock', () => {
    expect(getBookingIssues(draft, new Date(2027, 0, 15, 10))).toEqual({});
    expect(getBookingIssues(draft, new Date(2027, 0, 15, 10, 0, 1))).toHaveProperty('start');
    expect(getBookingIssues(draft, new Date(2027, 0, 16, 8))).toHaveProperty('date');
    expect(getBookingIssues({ ...draft, date: '2027-02-29' }, morning)).toHaveProperty('date');
  });

  it('recognizes overlaps and permits adjacency in either direction', () => {
    const existing = { ...draft, id: 'existing' };
    const bookings = [existing];

    expect(findBookingConflict(bookings, draft)).toBe(existing);
    expect(findBookingConflict(bookings, { ...draft, start: '10:59', end: '11:29' })).toBe(existing);
    expect(findBookingConflict(bookings, { ...draft, start: '09:00', end: '11:00' })).toBe(existing);
    expect(findBookingConflict(bookings, { ...draft, start: '09:30', end: '10:00' })).toBeUndefined();
    expect(findBookingConflict(bookings, { ...draft, start: '11:00', end: '11:30' })).toBeUndefined();
    expect(findBookingConflict(bookings, { ...draft, date: '2027-01-16' })).toBeUndefined();
    expect(findBookingConflict(bookings, draft, existing.id)).toBeUndefined();
  });
});

describe('booking API', () => {
  it('persists bookings across clients, returns the selected day sorted, and deletes by id', async () => {
    const { api, newClient } = setup();
    const late = await api.create({ ...draft, start: '13:00', end: '13:30', title: '   ' });
    const early = await api.create({ ...draft, title: '  Planning  ' });
    const otherDay = await api.create({ ...draft, date: '2027-01-16' });
    const client = newClient();

    expect(late).not.toHaveProperty('title');
    expect(early.title).toBe('Planning');
    expect(await client.list(date)).toEqual([early, late]);
    expect(await client.list(otherDay.date)).toEqual([otherDay]);

    await client.remove(late.id);
    expect(await api.list(date)).toEqual([early]);
  });

  it('patches a booking without treating its own original slot as a conflict', async () => {
    const { api } = setup();
    const own = await api.create(draft);
    const updated = await api.update(own.id, { end: '11:30', title: '' });

    expect(updated).toEqual({ id: own.id, date, start: '10:00', end: '11:30' });
    expect(await api.list(date)).toEqual([updated]);
  });

  it('keeps the existing record after a conflicting update and frees a slot after deletion', async () => {
    const { api } = setup();
    const own = await api.create(draft);
    const other = await api.create({ ...draft, start: '11:00', end: '12:00' });

    await expect(api.update(own.id, { end: '11:01' })).rejects.toMatchObject({ status: 409 });
    expect(await api.list(date)).toEqual([own, other]);

    await api.remove(other.id);
    await expect(api.update(own.id, { end: '11:01' })).resolves.toMatchObject({ end: '11:01' });
  });

  it('persists exactly one winner when two requests race for the same slot', async () => {
    const { api, newClient } = setup();
    const attempts = await Promise.allSettled([api.create(draft), newClient().create(draft)]);

    const winner = attempts.find((attempt) => attempt.status === 'fulfilled');
    const loser = attempts.find((attempt) => attempt.status === 'rejected');
    expect(winner?.value).toMatchObject(draft);
    expect(loser?.reason).toBeInstanceOf(ApiError);
    expect(loser?.reason).toHaveProperty('status', 409);
    expect(await api.list(date)).toEqual([winner?.value]);
  });

  it('simulates a stale client with a separate persisted booking', async () => {
    const { api } = setup();
    const staleList = await api.list(date);
    expect(findBookingConflict(staleList, draft)).toBeUndefined();

    const external = await api.simulateConcurrentBooking(draft);
    await expect(api.create(draft)).rejects.toMatchObject({ status: 409 });
    expect(await api.list(date)).toEqual([external]);
  });

  it('retains historical listings and rejects writes into a past or invalid slot', async () => {
    const { api, setClock } = setup();
    const historical = await api.create(draft);
    const upcoming = await api.create({ ...draft, date: '2027-01-16' });
    setClock(new Date(2027, 0, 16, 8));

    expect(await api.list(date)).toEqual([historical]);
    await expect(api.create(draft)).rejects.toMatchObject({ status: 400, issues: { date: expect.any(String) } });
    await expect(api.update(upcoming.id, { date })).rejects.toMatchObject({ status: 400 });
    await expect(api.update(upcoming.id, { end: '10:29' })).rejects.toMatchObject({
      status: 400,
      issues: { end: expect.any(String) },
    });
    expect(await api.list(upcoming.date)).toEqual([upcoming]);
  });

  it('reports a missing booking for update and removal', async () => {
    const { api } = setup();
    await expect(api.update('missing', draft)).rejects.toMatchObject({ status: 404 });
    await expect(api.remove('missing')).rejects.toMatchObject({ status: 404 });
  });
});
