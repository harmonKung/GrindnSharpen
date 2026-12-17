import { useEffect, useRef, useState } from 'react';
import {
  Routine,
  ScheduledWorkout,
  createTrainingSchedule,
  getTrainingCalendar,
  moveScheduledWorkout,
} from '../api';

type Props = {
  accessToken: string;
  routine: Routine | null;
  profileDaysPerWeek?: number | null;
  scheduleRevision?: number;
  preferredDays?: string[] | null;
  onStartWorkout: (routineDayId: string) => void;
};

const weekdays = [
  { value: 0, name: 'Sunday', shortName: 'Sun' },
  { value: 1, name: 'Monday', shortName: 'Mon' },
  { value: 2, name: 'Tuesday', shortName: 'Tue' },
  { value: 3, name: 'Wednesday', shortName: 'Wed' },
  { value: 4, name: 'Thursday', shortName: 'Thu' },
  { value: 5, name: 'Friday', shortName: 'Fri' },
  { value: 6, name: 'Saturday', shortName: 'Sat' },
];

const defaultWeekOrder = [1, 3, 5, 6, 0, 2, 4];

function localDateString(date: Date) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function tomorrowDate() {
  const date = new Date();
  date.setDate(date.getDate() + 1);
  return localDateString(date);
}

function formatScheduledDate(value: string) {
  return new Date(`${value.slice(0, 10)}T12:00:00`).toLocaleDateString(undefined, {
    weekday: 'long',
    month: 'short',
    day: 'numeric',
  });
}

function initialWeekdays(daysPerWeek: number, preferredDays?: string[] | null) {
  const preferred = (preferredDays ?? [])
    .map((day) => weekdays.find((weekday) => weekday.name.toLowerCase() === day.toLowerCase())?.value)
    .filter((day): day is number => day !== undefined);
  if (preferred.length === daysPerWeek) return preferred.sort((a, b) => a - b);
  return defaultWeekOrder.slice(0, daysPerWeek).sort((a, b) => a - b);
}

function scheduledWeekdays(workouts: ScheduledWorkout[]) {
  return [...new Set(workouts
    .filter((workout) => workout.status === 'scheduled')
    .map((workout) => {
      const [year, month, day] = workout.scheduledDate.slice(0, 10).split('-').map(Number);
      return new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    }))].sort((a, b) => a - b);
}

function adjustedWeekdays(current: number[], daysPerWeek: number, preferredDays?: string[] | null) {
  const selected = current.length ? current : initialWeekdays(daysPerWeek, preferredDays);
  if (selected.length >= daysPerWeek) return selected.slice(0, daysPerWeek);

  return [...selected, ...defaultWeekOrder
    .filter((day) => !selected.includes(day))
    .slice(0, daysPerWeek - selected.length)].sort((a, b) => a - b);
}

export function TrainingCalendar({
  accessToken,
  routine,
  profileDaysPerWeek,
  scheduleRevision = 0,
  preferredDays,
  onStartWorkout,
}: Props) {
  const [workouts, setWorkouts] = useState<ScheduledWorkout[]>([]);
  const [visibleMonth, setVisibleMonth] = useState(() => {
    const today = new Date();
    return new Date(today.getFullYear(), today.getMonth(), 1);
  });
  const [selectedWorkoutId, setSelectedWorkoutId] = useState<string | null>(null);
  const [selectedWeekdays, setSelectedWeekdays] = useState<number[]>([]);
  const [moveDates, setMoveDates] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [calendarLoaded, setCalendarLoaded] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [movingId, setMovingId] = useState<string | null>(null);
  const [error, setError] = useState('');
  const [message, setMessage] = useState('');
  const lastScheduleRevision = useRef(scheduleRevision);
  const initialMonthSet = useRef(false);
  const scheduleDaysPerWeek = profileDaysPerWeek ?? routine?.daysPerWeek ?? 0;
  const currentScheduleWeekdays = scheduledWeekdays(workouts);
  const hasUpcomingSchedule = currentScheduleWeekdays.length > 0;
  const showScheduleEditor = editingSchedule || (calendarLoaded && !hasUpcomingSchedule);

  async function refreshCalendar() {
    const response = await getTrainingCalendar(accessToken);
    setWorkouts(response.workouts);
  }

  function setCalendarWorkouts(nextWorkouts: ScheduledWorkout[]) {
    setWorkouts(nextWorkouts);
    if (initialMonthSet.current) return;
    initialMonthSet.current = true;
    const firstUpcoming = nextWorkouts
      .filter((workout) => workout.status === 'scheduled')
      .sort((a, b) => a.scheduledDate.localeCompare(b.scheduledDate))[0];
    if (firstUpcoming) {
      const [year, month] = firstUpcoming.scheduledDate.slice(0, 10).split('-').map(Number);
      setVisibleMonth(new Date(year, month - 1, 1));
    }
  }

  useEffect(() => {
    setSelectedWeekdays(scheduleDaysPerWeek ? initialWeekdays(scheduleDaysPerWeek, preferredDays) : []);
  }, [routine?.id, scheduleDaysPerWeek, preferredDays]);

  useEffect(() => {
    if (currentScheduleWeekdays.length === scheduleDaysPerWeek) {
      setSelectedWeekdays(currentScheduleWeekdays);
    }
  }, [workouts, scheduleDaysPerWeek]);

  useEffect(() => {
    if (scheduleRevision === lastScheduleRevision.current || !routine || !calendarLoaded) return;
    lastScheduleRevision.current = scheduleRevision;

    const nextWeekdays = adjustedWeekdays(currentScheduleWeekdays, scheduleDaysPerWeek, preferredDays);
    setSelectedWeekdays(nextWeekdays);
    setSavingSchedule(true);
    setError('');
    setMessage('');
    createTrainingSchedule(accessToken, routine.id, nextWeekdays)
      .then(async (result) => {
        await refreshCalendar();
        setEditingSchedule(false);
        setMessage(`Calendar updated to ${scheduleDaysPerWeek} days per week (${result.scheduledCount} sessions).`);
      })
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not update calendar schedule'))
      .finally(() => setSavingSchedule(false));
  }, [scheduleRevision, calendarLoaded, routine?.id]);

  useEffect(() => {
    setLoading(true);
    setCalendarLoaded(false);
    setSelectedWorkoutId(null);
    initialMonthSet.current = false;
    setError('');
    getTrainingCalendar(accessToken)
      .then((response) => setCalendarWorkouts(response.workouts))
      .catch((err) => setError(err instanceof Error ? err.message : 'Could not load training calendar'))
      .finally(() => {
        setLoading(false);
        setCalendarLoaded(true);
      });
  }, [accessToken]);

  useEffect(() => {
    if (!selectedWorkoutId) return;
    function closeOnEscape(event: KeyboardEvent) {
      if (event.key === 'Escape') setSelectedWorkoutId(null);
    }
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [selectedWorkoutId]);

  async function saveSchedule() {
    if (!routine) return;
    setSavingSchedule(true);
    setError('');
    setMessage('');
    try {
      const result = await createTrainingSchedule(accessToken, routine.id, selectedWeekdays);
      await refreshCalendar();
      setEditingSchedule(false);
      setMessage(`Schedule saved with ${result.scheduledCount} sessions.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save schedule');
    } finally {
      setSavingSchedule(false);
    }
  }

  async function moveWorkout(workout: ScheduledWorkout) {
    const scheduledDate = moveDates[workout.id] ?? tomorrowDate();
    setMovingId(workout.id);
    setError('');
    setMessage('');
    try {
      await moveScheduledWorkout(accessToken, workout.id, scheduledDate);
      await refreshCalendar();
      setMessage(`${workout.routineDayName} moved to ${formatScheduledDate(scheduledDate)}.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not move workout');
    } finally {
      setMovingId(null);
    }
  }

  function toggleWeekday(value: number) {
    setSelectedWeekdays((current) => current.includes(value)
      ? current.filter((day) => day !== value)
      : [...current, value].sort((a, b) => a - b));
  }

  function cancelScheduleEdit() {
    setSelectedWeekdays(adjustedWeekdays(currentScheduleWeekdays, scheduleDaysPerWeek, preferredDays));
    setEditingSchedule(false);
  }

  const missedWorkouts = workouts.filter((workout) => workout.status === 'missed');
  const upcomingWorkouts = workouts.filter((workout) => workout.status === 'scheduled');
  const selectedWorkout = workouts.find((workout) => workout.id === selectedWorkoutId) ?? null;
  const selectedRoutineDay = selectedWorkout
    ? routine?.days.find((day) => day.id === selectedWorkout.routineDayId)
    : undefined;
  const monthStart = new Date(visibleMonth.getFullYear(), visibleMonth.getMonth(), 1);
  const calendarStart = new Date(monthStart);
  calendarStart.setDate(1 - monthStart.getDay());
  const calendarDates = Array.from({ length: 42 }, (_, index) => {
    const date = new Date(calendarStart);
    date.setDate(calendarStart.getDate() + index);
    return date;
  });
  const workoutsByDate = new Map<string, ScheduledWorkout[]>();
  for (const workout of upcomingWorkouts) {
    const date = workout.scheduledDate.slice(0, 10);
    workoutsByDate.set(date, [...(workoutsByDate.get(date) ?? []), workout]);
  }
  const selectedMoveDate = selectedWorkout
    ? moveDates[selectedWorkout.id] ?? tomorrowDate()
    : '';

  function changeMonth(offset: number) {
    setVisibleMonth((current) => new Date(current.getFullYear(), current.getMonth() + offset, 1));
  }

  function shortWorkoutLabel(name: string) {
    return name.replace(/\s+/g, '');
  }

  return (
    <section className="training-calendar" aria-labelledby="training-calendar-title">
      <div className="training-calendar-heading">
        <div>
          <p className="section-label">Make it a habit</p>
          <h2 id="training-calendar-title">Training calendar</h2>
        </div>
        {loading && <span className="calendar-loading" role="status">Loading...</span>}
      </div>

      {routine && showScheduleEditor ? (
        <div className="calendar-schedule-setup">
          <div>
            <h3>Choose your training days</h3>
            <p>We’ll place workouts on your selected days and cycle through your routine days.</p>
          </div>
          <fieldset className="calendar-weekday-options">
            <legend>Pick {scheduleDaysPerWeek} days each week</legend>
            {weekdays.map((weekday) => (
              <label key={weekday.value} className={selectedWeekdays.includes(weekday.value) ? 'selected' : ''}>
                <input
                  type="checkbox"
                  checked={selectedWeekdays.includes(weekday.value)}
                  onChange={() => toggleWeekday(weekday.value)}
                />
                <span>{weekday.shortName}</span>
              </label>
            ))}
          </fieldset>
          <button
            type="button"
            className="primary-button"
            disabled={savingSchedule || selectedWeekdays.length !== scheduleDaysPerWeek}
            onClick={saveSchedule}
          >
            {savingSchedule
              ? 'Saving...'
              : `${hasUpcomingSchedule ? 'Update' : 'Save'} ${scheduleDaysPerWeek}-day/week schedule`}
          </button>
          {hasUpcomingSchedule && (
            <button type="button" className="ghost-button" disabled={savingSchedule} onClick={cancelScheduleEdit}>
              Cancel
            </button>
          )}
        </div>
      ) : routine ? (
        <div className="calendar-schedule-summary">
          <div>
            <strong>{currentScheduleWeekdays.length} training days each week</strong>
            {currentScheduleWeekdays.length !== scheduleDaysPerWeek && (
              <p>Your profile is set to {scheduleDaysPerWeek} days per week. Update the calendar to match.</p>
            )}
          </div>
          <button type="button" className="secondary-button" disabled={savingSchedule} onClick={() => setEditingSchedule(true)}>
            Edit schedule
          </button>
        </div>
      ) : (
        <p className="calendar-empty">Generate a routine to schedule your training days.</p>
      )}

      <section className="calendar-month" aria-labelledby="calendar-upcoming-title">
        <div className="calendar-list-heading">
          <div>
            <h3 id="calendar-upcoming-title">Upcoming workouts</h3>
            <p>{upcomingWorkouts.length} scheduled</p>
          </div>
          <div className="calendar-month-controls" aria-label="Calendar navigation">
            <button type="button" className="calendar-month-button" aria-label="Previous month" onClick={() => changeMonth(-1)}>‹</button>
            <strong aria-live="polite">
              {visibleMonth.toLocaleDateString(undefined, { month: 'long', year: 'numeric' })}
            </strong>
            <button type="button" className="calendar-month-button" aria-label="Next month" onClick={() => changeMonth(1)}>›</button>
            <button
              type="button"
              className="calendar-today-button"
              onClick={() => {
                const today = new Date();
                setVisibleMonth(new Date(today.getFullYear(), today.getMonth(), 1));
              }}
            >
              Today
            </button>
          </div>
        </div>
        <div className="calendar-grid" role="group" aria-label="Upcoming workout calendar">
          {weekdays.map((weekday) => (
            <div className="calendar-weekday" key={weekday.value}>{weekday.shortName}</div>
          ))}
          {calendarDates.map((date) => {
            const dateKey = localDateString(date);
            const dayWorkouts = workoutsByDate.get(dateKey) ?? [];
            const isCurrentMonth = date.getMonth() === visibleMonth.getMonth();
            return (
              <div
                className={`calendar-day${isCurrentMonth ? '' : ' outside-month'}${dateKey === localDateString(new Date()) ? ' today' : ''}`}
                key={dateKey}
              >
                <span className="calendar-day-number">{date.getDate()}</span>
                {dayWorkouts.map((workout) => (
                  <button
                    type="button"
                    className="calendar-workout-chip"
                    key={workout.id}
                    aria-label={`Open ${workout.routineDayName} workout on ${dateKey}`}
                    onClick={() => setSelectedWorkoutId(workout.id)}
                  >
                    {shortWorkoutLabel(workout.routineDayName)}
                  </button>
                ))}
              </div>
            );
          })}
        </div>
        {!upcomingWorkouts.length && <p className="calendar-empty">No upcoming workouts scheduled.</p>}
      </section>

      <div className="calendar-workout-groups">
        <section aria-labelledby="calendar-missed-title">
          <div className="calendar-list-heading">
            <h3 id="calendar-missed-title">Missed sessions</h3>
            <span>{missedWorkouts.length}</span>
          </div>
          {missedWorkouts.length ? (
            <ul className="calendar-workout-list">
              {missedWorkouts.map((workout) => (
                <li key={workout.id} className="calendar-workout missed">
                  <div className="calendar-workout-date">
                    <strong>{workout.routineDayName}</strong>
                    <span>Missed {formatScheduledDate(workout.scheduledDate)}</span>
                  </div>
                  <div className="calendar-workout-actions">
                    <label className="visually-hidden" htmlFor={`move-date-${workout.id}`}>New date for {workout.routineDayName}</label>
                    <input
                      id={`move-date-${workout.id}`}
                      type="date"
                      min={localDateString(new Date())}
                      value={moveDates[workout.id] ?? tomorrowDate()}
                      onChange={(event) => setMoveDates((current) => ({ ...current, [workout.id]: event.target.value }))}
                    />
                    <button
                      type="button"
                      className="calendar-move-button"
                      disabled={movingId === workout.id || !(moveDates[workout.id] ?? tomorrowDate())}
                      onClick={() => moveWorkout(workout)}
                    >
                      {movingId === workout.id ? 'Moving...' : 'Reschedule'}
                    </button>
                    <button type="button" className="secondary-button" onClick={() => onStartWorkout(workout.routineDayId)}>
                      Start now
                    </button>
                  </div>
                </li>
              ))}
            </ul>
          ) : <p className="calendar-empty">You’re all caught up.</p>}
        </section>
      </div>

      {(error || message) && (
        <p className={error ? 'calendar-feedback error' : 'calendar-feedback'} role={error ? 'alert' : 'status'}>
          {error || message}
        </p>
      )}
      {selectedWorkout && (
        <div className="calendar-dialog-backdrop" onMouseDown={(event) => {
          if (event.target === event.currentTarget) setSelectedWorkoutId(null);
        }}>
          <section
            className="calendar-workout-dialog"
            role="dialog"
            aria-modal="true"
            aria-labelledby="calendar-workout-dialog-title"
          >
            <div className="calendar-workout-dialog-heading">
              <div>
                <p className="section-label">{formatScheduledDate(selectedWorkout.scheduledDate)}</p>
                <h3 id="calendar-workout-dialog-title">{selectedWorkout.routineDayName}</h3>
                <p>{selectedWorkout.routineName}</p>
              </div>
              <button
                type="button"
                className="calendar-month-button"
                aria-label="Close workout details"
                onClick={() => setSelectedWorkoutId(null)}
              >
                ×
              </button>
            </div>
            {selectedRoutineDay ? (
              <>
                {selectedRoutineDay.focus.length > 0 && (
                  <p className="calendar-workout-focus">Focus: {selectedRoutineDay.focus.join(', ')}</p>
                )}
                <h4>Workout plan</h4>
                <ul className="calendar-exercise-list">
                  {selectedRoutineDay.exercises.map((exercise) => (
                    <li key={exercise.id}>
                      <strong>{exercise.name}</strong>
                      <span>{exercise.sets} sets · {exercise.repMin}–{exercise.repMax} reps</span>
                    </li>
                  ))}
                </ul>
              </>
            ) : (
              <p className="calendar-empty">Exercise details are not available for this workout.</p>
            )}
            <div className="calendar-dialog-actions">
              <label htmlFor={`dialog-move-date-${selectedWorkout.id}`}>Reschedule</label>
              <input
                id={`dialog-move-date-${selectedWorkout.id}`}
                type="date"
                min={localDateString(new Date())}
                value={selectedMoveDate}
                onChange={(event) => setMoveDates((current) => ({ ...current, [selectedWorkout.id]: event.target.value }))}
              />
              <button
                type="button"
                className="calendar-move-button"
                disabled={movingId === selectedWorkout.id || !selectedMoveDate}
                onClick={() => moveWorkout(selectedWorkout)}
              >
                {movingId === selectedWorkout.id ? 'Moving...' : 'Move'}
              </button>
              <button
                type="button"
                className="secondary-button"
                onClick={() => {
                  setSelectedWorkoutId(null);
                  onStartWorkout(selectedWorkout.routineDayId);
                }}
              >
                Start workout
              </button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
