import { useCallback, useEffect, useRef, useState } from 'react'
import type { FormEvent, ReactNode } from 'react'
import { ApiError, bookingApi } from './booking-api'
import { addDays, findBookingConflict, formatLocalDate, getBookingIssues } from './bookings'
import type { Booking, BookingDraft, BookingIssues } from './bookings'

const icons = {
  room: <><rect x="4" y="4" width="16" height="16" rx="3" /><path d="M8 20v-9h8v9M12 15h.01" /></>,
  clock: <><circle cx="12" cy="12" r="8" /><path d="M12 8v4l3 2" /></>,
  left: <path d="m14 6-6 6 6 6" />,
  right: <path d="m10 6 6 6-6 6" />,
  edit: <path d="m16 4 4 4M4 20l5-1 11-11a2.8 2.8 0 0 0-4-4L5 15z" />,
  delete: <path d="M4 7h16M9 7V4h6v3m3 0-1 13H7L6 7m4 4v5m4-5v5" />,
  calendar: <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M8 3v4m8-4v4M4 10h16m-11 5h.01m3 0h.01m3 0h.01" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
} satisfies Record<string, ReactNode>

function Icon({ name }: { name: keyof typeof icons }) {
  return (
    <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      {icons[name]}
    </svg>
  )
}

type AgendaState = { date: string; bookings: Booking[]; loading: boolean; error?: string }
type Notice = { kind: 'error' | 'success'; message: string }

const dateFormatter = new Intl.DateTimeFormat('ru-RU', {
  weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
})

const durationFormatter = new Intl.NumberFormat('ru-RU', {
  style: 'unit', unit: 'minute', unitDisplay: 'short',
})

function dateLabel(date: string) {
  const formatted = dateFormatter.format(new Date(date + 'T12:00:00'))
  return formatted.charAt(0).toLocaleUpperCase('ru-RU') + formatted.slice(1)
}

function timeToMinutes(time: string) {
  return Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
}

function asTime(minutes: number) {
  return String(Math.floor(minutes / 60)).padStart(2, '0') + ':' + String(minutes % 60).padStart(2, '0')
}

function firstBookableMinute(now: Date) {
  const nextMinute = now.getHours() * 60 + now.getMinutes()
    + Number(now.getSeconds() > 0 || now.getMilliseconds() > 0)
  return Math.max(9 * 60, nextMinute)
}

function blankDraft(date: string): BookingDraft {
  return { date, start: '', end: '', title: '' }
}

function messageFrom(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : fallback
}

function Feedback({ notice }: { notice: Notice }) {
  return (
    <p className={'notice notice--' + notice.kind} role={notice.kind === 'error' ? 'alert' : 'status'}>
      {notice.message}
    </p>
  )
}

export default function App({ api = bookingApi }: { api?: typeof bookingApi }) {
  const [now, setNow] = useState(() => new Date())
  const [date, setDate] = useState(() => formatLocalDate(new Date()))
  const [agenda, setAgenda] = useState<AgendaState>({ date, bookings: [], loading: true })
  const [draft, setDraft] = useState<BookingDraft>(() => blankDraft(date))
  const [editingId, setEditingId] = useState<string>()
  const [pendingDelete, setPendingDelete] = useState<string>()
  const [pending, setPending] = useState<'save' | 'delete'>()
  const [simulateConflict, setSimulateConflict] = useState(false)
  const [issues, setIssues] = useState<BookingIssues>({})
  const [formNotice, setFormNotice] = useState<Notice>()
  const [agendaNotice, setAgendaNotice] = useState<Notice>()
  const requestId = useRef(0)
  const scheduleHeading = useRef<HTMLHeadingElement>(null)
  const editorHeading = useRef<HTMLHeadingElement>(null)
  const startInput = useRef<HTMLInputElement>(null)
  const endInput = useRef<HTMLInputElement>(null)

  const today = formatLocalDate(now)
  const earliest = date === today ? firstBookableMinute(now) : 9 * 60
  const lastStart = 17 * 60 + 30
  const pastDate = date < today
  const canBook = !pastDate && earliest <= lastStart
  const loading = agenda.date !== date || agenda.loading
  const bookings = agenda.date === date ? agenda.bookings : []
  const formDisabled = Boolean(pending) || !canBook || loading || Boolean(agenda.error)

  const loadBookings = useCallback(async (selectedDate: string) => {
    const id = ++requestId.current
    setAgenda((current) => ({
      date: selectedDate,
      bookings: current.date === selectedDate ? current.bookings : [],
      loading: true,
    }))

    try {
      const entries = await api.list(selectedDate)
      if (id === requestId.current) {
        setAgenda({ date: selectedDate, bookings: entries, loading: false })
      }
    } catch (error) {
      if (id === requestId.current) {
        setAgenda((current) => ({
          ...current,
          loading: false,
          error: messageFrom(error, 'Не удалось загрузить расписание.'),
        }))
      }
    }
  }, [api])

  useEffect(() => {
    void loadBookings(date)
    return () => { requestId.current += 1 }
  }, [date, loadBookings])

  useEffect(() => {
    const refresh = () => setNow(new Date())
    const timer = window.setInterval(refresh, 15_000)
    window.addEventListener('focus', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
    }
  }, [])

  function resetEditor(selectedDate: string) {
    setEditingId(undefined)
    setDraft(blankDraft(selectedDate))
    setIssues({})
    setFormNotice(undefined)
    setSimulateConflict(false)
  }

  function selectDate(selectedDate: string) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(selectedDate) || selectedDate.startsWith('0000-') || selectedDate === date || pending) return

    setDate(selectedDate)
    resetEditor(selectedDate)
    setPendingDelete(undefined)
    setAgendaNotice(undefined)
  }

  function editBooking(booking: Booking) {
    setEditingId(booking.id)
    setDraft({ date: booking.date, start: booking.start, end: booking.end, title: booking.title ?? '' })
    setIssues({})
    setFormNotice(undefined)
    setAgendaNotice(undefined)
    setPendingDelete(undefined)
    setSimulateConflict(false)
    editorHeading.current?.focus()
  }

  function updateDraft(field: 'start' | 'end' | 'title', value: string) {
    setDraft((current) => ({ ...current, [field]: value }))
    setIssues({})
    setFormNotice(undefined)
  }

  async function saveBooking(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (formDisabled) return

    const validationIssues = getBookingIssues(draft, new Date())
    setIssues(validationIssues)
    setFormNotice(undefined)

    if (Object.keys(validationIssues).length > 0) {
      if (validationIssues.start) startInput.current?.focus()
      else if (validationIssues.end) endInput.current?.focus()
      return
    }

    const conflict = findBookingConflict(bookings, draft, editingId)
    if (conflict) {
      setFormNotice({
        kind: 'error',
        message: 'Время пересекается с бронью ' + conflict.start + '–' + conflict.end + '. Выберите другое время.',
      })
      return
    }

    setPending('save')
    setAgendaNotice(undefined)
    setPendingDelete(undefined)

    try {
      if (editingId) {
        await api.update(editingId, draft)
      } else {
        if (simulateConflict) {
          setSimulateConflict(false)
          await api.simulateConcurrentBooking(draft)
        }
        await api.create(draft)
      }

      resetEditor(date)
      setFormNotice({ kind: 'success', message: editingId ? 'Изменения сохранены.' : 'Бронь создана.' })
      await loadBookings(date)
    } catch (error) {
      if (error instanceof ApiError && error.status === 409) {
        setFormNotice({
          kind: 'error',
          message: 'Это время только что заняли. Расписание обновляется, данные формы сохранены.',
        })
        await loadBookings(date)
      } else if (error instanceof ApiError && error.status === 404) {
        setFormNotice({
          kind: 'error',
          message: 'Эту бронь уже удалили. Чтобы сохранить введённые данные, создайте новую бронь.',
        })
        setEditingId(undefined)
        await loadBookings(date)
      } else {
        if (error instanceof ApiError && error.issues) setIssues(error.issues)
        setFormNotice({ kind: 'error', message: messageFrom(error, 'Не удалось сохранить бронь. Попробуйте ещё раз.') })
      }
    } finally {
      setPending(undefined)
    }
  }

  async function deleteBooking(id: string) {
    if (pending) return

    setPending('delete')
    setAgendaNotice(undefined)

    try {
      let successMessage = 'Бронь удалена.'
      try {
        await api.remove(id)
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 404)) throw error
        successMessage = 'Эту бронь уже удалили.'
      }

      setPendingDelete(undefined)
      if (editingId === id) resetEditor(date)
      setAgendaNotice({ kind: 'success', message: successMessage })
      await loadBookings(date)
      scheduleHeading.current?.focus()
    } catch (error) {
      setAgendaNotice({ kind: 'error', message: messageFrom(error, 'Не удалось удалить бронь. Попробуйте ещё раз.') })
    } finally {
      setPending(undefined)
    }
  }

  const selectedDateLabel = dateLabel(date)

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="brand">
          <span className="brand-icon"><Icon name="room" /></span>
          <span className="brand-copy">Бронирование</span>
        </div>
        <div className="room-hours"><Icon name="clock" /><span>09:00–18:00</span></div>
      </header>

      <main className="main-content">
        <div className="page-intro">
          <h1 className="page-title">Переговорная</h1>
          <p className="page-description">Выберите день и забронируйте время для встречи.</p>
        </div>

        <div className="workspace-grid">
          <section className="panel schedule-panel" aria-labelledby="schedule-title">
            <header className="panel-heading">
              <h2 id="schedule-title" ref={scheduleHeading} tabIndex={-1}>Расписание</h2>
              <div className="date-controls">
                <button type="button" className="icon-button" aria-label="Предыдущий день" disabled={Boolean(pending)}
                  onClick={() => selectDate(addDays(date, -1))}><Icon name="left" /></button>
                <label htmlFor="schedule-date" className="sr-only">Дата</label>
                <input type="date" id="schedule-date" className="date-input" value={date} min="0001-01-01" max="9999-12-31"
                  disabled={Boolean(pending)} onChange={(event) => selectDate(event.target.value)} />
                <button type="button" className="icon-button" aria-label="Следующий день" disabled={Boolean(pending)}
                  onClick={() => selectDate(addDays(date, 1))}><Icon name="right" /></button>
                <button type="button" className="today-button" disabled={Boolean(pending)}
                  onClick={() => selectDate(formatLocalDate(new Date()))}>Сегодня</button>
              </div>
            </header>

            <div className="schedule-summary"><h3>{selectedDateLabel}</h3></div>
            {agendaNotice && <Feedback notice={agendaNotice} />}

            {loading ? (
              <div className="state-block" role="status"><Icon name="clock" /><p>Загружаем расписание…</p></div>
            ) : agenda.error ? (
              <div className="state-block">
                <p role="alert">{agenda.error}</p>
                <button type="button" className="secondary-button" disabled={Boolean(pending)}
                  onClick={() => void loadBookings(date)}>Повторить</button>
              </div>
            ) : bookings.length === 0 ? (
              <div className="state-block">
                <Icon name="calendar" />
                <strong>Бронирований нет</strong>
                {canBook && <p>Выберите время, чтобы добавить встречу.</p>}
              </div>
            ) : (
              <ul className="agenda-list" aria-label="Бронирования на выбранную дату">
                {bookings.map((booking) => {
                  const timeRange = booking.start + '–' + booking.end
                  return (
                    <li className="agenda-item" key={booking.id}>
                      <div className="agenda-time"><time>{booking.start}</time><span>–</span><time>{booking.end}</time></div>
                      <div className="agenda-details">
                        <span className="agenda-title">{booking.title || 'Без названия'}</span>
                        <span className="agenda-duration">
                          {durationFormatter.format(timeToMinutes(booking.end) - timeToMinutes(booking.start))}
                        </span>
                      </div>
                      <div className="agenda-actions">
                        <button type="button" className="icon-button" title="Редактировать бронь"
                          aria-label={'Редактировать бронь ' + timeRange}
                          disabled={!canBook || Boolean(pending)} onClick={() => editBooking(booking)}>
                          <Icon name="edit" />
                        </button>
                        <button type="button" className="icon-button icon-button--danger" title="Удалить бронь"
                          aria-label={'Удалить бронь ' + timeRange} disabled={Boolean(pending)}
                          aria-expanded={pendingDelete === booking.id}
                          onClick={() => {
                            setAgendaNotice(undefined)
                            setPendingDelete(pendingDelete === booking.id ? undefined : booking.id)
                          }}>
                          <Icon name="delete" />
                        </button>
                      </div>
                      {pendingDelete === booking.id && (
                        <div className="delete-confirmation" role="group" aria-label="Подтверждение удаления">
                          <p>Удалить бронь на {timeRange}?</p>
                          <button type="button" className="secondary-button" disabled={Boolean(pending)}
                            onClick={() => setPendingDelete(undefined)}>Отмена</button>
                          <button type="button" className="danger-button" disabled={Boolean(pending)}
                            onClick={() => void deleteBooking(booking.id)}>
                            {pending === 'delete' ? 'Удаляем…' : 'Подтвердить удаление'}
                          </button>
                        </div>
                      )}
                    </li>
                  )
                })}
              </ul>
            )}
          </section>

          <section className="panel editor-panel" aria-labelledby="editor-title">
            <header className="panel-heading">
              <h2 id="editor-title" ref={editorHeading} tabIndex={-1}>
                {editingId ? 'Редактирование брони' : 'Новое бронирование'}
              </h2>
              <p>{selectedDateLabel}</p>
            </header>

            <form className="booking-form" noValidate onSubmit={(event) => void saveBooking(event)}>
              <div className="time-fields">
                <div className="field">
                  <label htmlFor="booking-start">Начало</label>
                  <input id="booking-start" type="time" ref={startInput} step={60}
                    min={asTime(Math.min(earliest, lastStart))} max="17:30"
                    required value={draft.start} disabled={formDisabled} aria-invalid={Boolean(issues.start)}
                    aria-describedby={issues.start ? 'start-error booking-rules' : 'booking-rules'}
                    onChange={(event) => updateDraft('start', event.target.value)} />
                  {issues.start && <span className="field-error" id="start-error" role="alert">{issues.start}</span>}
                </div>
                <div className="field">
                  <label htmlFor="booking-end">Окончание</label>
                  <input id="booking-end" type="time" ref={endInput} step={60} min="09:30" max="18:00"
                    required value={draft.end} disabled={formDisabled} aria-invalid={Boolean(issues.end)}
                    aria-describedby={issues.end ? 'end-error booking-rules' : 'booking-rules'}
                    onChange={(event) => updateDraft('end', event.target.value)} />
                  {issues.end && <span className="field-error" id="end-error" role="alert">{issues.end}</span>}
                </div>
              </div>

              <p className="form-hint" id="booking-rules">Длительность от 30 минут до 2 часов.</p>

              <div className="field">
                <label htmlFor="booking-title">Название <span className="optional-label">необязательно</span></label>
                <input id="booking-title" type="text" placeholder="Например, встреча команды" value={draft.title ?? ''}
                  disabled={formDisabled}
                  onChange={(event) => updateDraft('title', event.target.value)} />
              </div>

              {!canBook && (
                <p className="form-hint" role="status">
                  {pastDate ? 'На прошедшую дату можно посмотреть и удалить брони.' : 'На сегодня нет доступного времени для новой брони. Выберите другую дату.'}
                </p>
              )}
              {issues.date && <p className="field-error" role="alert">{issues.date}</p>}
              {formNotice && <Feedback notice={formNotice} />}

              <div className="form-actions">
                <button type="submit" className="primary-button" disabled={formDisabled}>
                  {!editingId && <Icon name="plus" />}
                  {pending === 'save' ? 'Сохраняем…' : editingId ? 'Сохранить изменения' : 'Создать бронь'}
                </button>
                {editingId && (
                  <button type="button" className="secondary-button" disabled={Boolean(pending)}
                    onClick={() => resetEditor(date)}>Отменить редактирование</button>
                )}
              </div>

              {!editingId && (
                <label className="demo-toggle">
                  <input type="checkbox" checked={simulateConflict} disabled={formDisabled}
                    onChange={(event) => setSimulateConflict(event.target.checked)} />
                  <span>Смоделировать конфликт на сервере</span>
                </label>
              )}
            </form>
          </section>
        </div>
      </main>
    </div>
  )
}
