import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Routine, ScheduledWorkout } from '../api';
import { TrainingCalendar } from './TrainingCalendar';

const calendarApi = vi.hoisted(() => ({
  createTrainingSchedule: vi.fn(),
  getTrainingCalendar: vi.fn(),
  moveScheduledWorkout: vi.fn(),
}));

vi.mock('../api', () => calendarApi);

const routine: Routine = {
  id: 'routine-1',
  name: 'Strength plan',
  goal: 'strength',
  experienceLevel: 'beginner',
  daysPerWeek: 2,
  sessionDurationMin: 60,
  status: 'active',
  generationSource: 'rules',
  createdAt: '2026-06-01T12:00:00.000Z',
  days: [
    {
      id: 'day-1',
      dayNumber: 1,
      name: 'Upper body',
      focus: ['Chest', 'Back'],
      exercises: [
        {
          id: 'exercise-1',
          name: 'Bench press',
          primaryMuscle: 'Chest',
          order: 1,
          sets: 3,
          repMin: 8,
          repMax: 12,
          targetRir: 2,
          restSeconds: 90,
        },
      ],
    },
    {
      id: 'day-2',
      dayNumber: 2,
      name: 'Lower body',
      focus: ['Legs'],
      exercises: [],
    },
  ],
};

const workouts: ScheduledWorkout[] = [
  {
    id: 'scheduled-1',
    routineId: 'routine-1',
    routineDayId: 'day-1',
    routineName: 'Strength plan',
    routineDayName: 'Upper body',
    scheduledDate: '2026-07-01',
    status: 'scheduled',
  },
  {
    id: 'scheduled-2',
    routineId: 'routine-1',
    routineDayId: 'day-2',
    routineName: 'Strength plan',
    routineDayName: 'Lower body',
    scheduledDate: '2026-06-20',
    status: 'missed',
  },
];

describe('TrainingCalendar', () => {
  beforeEach(() => {
    calendarApi.createTrainingSchedule.mockReset().mockResolvedValue({
      message: 'Training schedule created',
      scheduledCount: 8,
    });
    calendarApi.getTrainingCalendar.mockReset().mockResolvedValue({ workouts });
    calendarApi.moveScheduledWorkout.mockReset().mockResolvedValue({ workout: workouts[1] });
  });

  it('lets the user build a recurring schedule from selected weekdays', async () => {
    const user = userEvent.setup();
    calendarApi.getTrainingCalendar.mockResolvedValue({
      workouts: [
        { ...workouts[0], scheduledDate: '2026-07-01' },
        { ...workouts[1], status: 'scheduled', scheduledDate: '2026-06-22' },
      ],
    });
    render(
      <TrainingCalendar
        accessToken="token"
        routine={routine}
        onStartWorkout={vi.fn()}
      />
    );

    await screen.findByRole('button', { name: 'Open Upper body workout on 2026-07-01' });
    await user.click(screen.getByRole('button', { name: 'Edit schedule' }));
    await user.click(screen.getByRole('checkbox', { name: 'Mon' }));
    await user.click(screen.getByRole('checkbox', { name: 'Sun' }));
    await user.click(screen.getByRole('button', { name: 'Update 2-day/week schedule' }));

    await waitFor(() => expect(calendarApi.createTrainingSchedule).toHaveBeenCalledWith(
      'token',
      'routine-1',
      [0, 3]
    ));
    expect(await screen.findByRole('status')).toHaveTextContent('Schedule saved with 8 sessions.');
  });

  it('updates the calendar frequency to match the profile when it differs from the routine', async () => {
    const user = userEvent.setup();
    render(
      <TrainingCalendar
        accessToken="token"
        routine={routine}
        profileDaysPerWeek={7}
        onStartWorkout={vi.fn()}
      />
    );

    await screen.findByText('Your profile is set to 7 days per week. Update the calendar to match.');
    await user.click(screen.getByRole('button', { name: 'Edit schedule' }));
    expect(screen.getByRole('group', { name: 'Pick 7 days each week' })).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Update 7-day/week schedule' }));
    await waitFor(() => expect(calendarApi.createTrainingSchedule).toHaveBeenCalledWith(
      'token',
      'routine-1',
      [0, 1, 2, 3, 4, 5, 6]
    ));
  });

  it('automatically reschedules when a saved profile schedule changes', async () => {
    const props = {
      accessToken: 'token',
      routine,
      profileDaysPerWeek: 2,
      scheduleRevision: 0,
      onStartWorkout: vi.fn(),
    };
    const { rerender } = render(<TrainingCalendar {...props} />);
    await screen.findByRole('button', { name: 'Open Upper body workout on 2026-07-01' });

    rerender(<TrainingCalendar {...props} profileDaysPerWeek={7} scheduleRevision={1} />);

    await waitFor(() => expect(calendarApi.createTrainingSchedule).toHaveBeenCalledWith(
      'token',
      'routine-1',
      [0, 1, 2, 3, 4, 5, 6]
    ));
    expect(await screen.findByText('Calendar updated to 7 days per week (8 sessions).')).toBeInTheDocument();
  });

  it('reschedules missed workouts and offers upcoming workout starts', async () => {
    const user = userEvent.setup();
    const onStartWorkout = vi.fn();
    render(
      <TrainingCalendar
        accessToken="token"
        routine={routine}
        onStartWorkout={onStartWorkout}
      />
    );

    await screen.findByText('Missed Saturday, Jun 20');
    const dateInput = screen.getByLabelText('New date for Lower body');
    await user.clear(dateInput);
    await user.type(dateInput, '2026-07-04');
    await user.click(screen.getByRole('button', { name: 'Reschedule' }));

    await waitFor(() => expect(calendarApi.moveScheduledWorkout).toHaveBeenCalledWith(
      'token',
      'scheduled-2',
      '2026-07-04'
    ));
    await user.click(screen.getByRole('button', { name: 'Open Upper body workout on 2026-07-01' }));
    expect(screen.getByRole('dialog')).toHaveTextContent('Bench press');
    await user.click(screen.getByRole('button', { name: 'Start workout' }));
    expect(onStartWorkout).toHaveBeenCalledWith('day-1');
  });

  it('shows workout details when a calendar session is selected', async () => {
    const user = userEvent.setup();
    render(
      <TrainingCalendar
        accessToken="token"
        routine={routine}
        onStartWorkout={vi.fn()}
      />
    );

    const calendarWorkout = await screen.findByRole('button', { name: 'Open Upper body workout on 2026-07-01' });
    expect(calendarWorkout).toHaveTextContent('Upperbody');
    await user.click(calendarWorkout);

    const details = screen.getByRole('dialog');
    expect(details).toHaveTextContent('Wednesday, Jul 1');
    expect(details).toHaveTextContent('Focus: Chest, Back');
    expect(details).toHaveTextContent('Bench press');
    expect(details).toHaveTextContent('3 sets · 8–12 reps');
    await user.click(screen.getByRole('button', { name: 'Close workout details' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();

    await user.click(calendarWorkout);
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });
});
