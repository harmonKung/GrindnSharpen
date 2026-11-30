import { beforeEach, describe, expect, it } from 'vitest';
import { Workout } from './api';
import {
  acknowledgeWorkoutSet,
  cacheUnitPreference,
  cacheWorkout,
  clearCachedWorkout,
  queueWorkoutCompletion,
  queueWorkoutSet,
  readCachedWorkout,
  readCachedUnitPreference,
} from './offlineWorkout';

const userId = 'user-1';
const workout: Workout = {
  id: 'workout-1',
  routineId: 'routine-1',
  routineDayId: 'day-1',
  routineName: 'Routine',
  dayNumber: 1,
  name: 'Push Day',
  status: 'in_progress',
  startedAt: '2026-06-24T12:00:00.000Z',
  completedAt: null,
  notes: null,
  exercises: [],
};

beforeEach(() => {
  localStorage.clear();
});

describe('offline workout storage', () => {
  it('restores the account unit preference offline', () => {
    cacheUnitPreference(userId, 'lb');

    expect(readCachedUnitPreference(userId)).toBe('lb');
    expect(readCachedUnitPreference('another-user')).toBeNull();
  });

  it('keeps only the latest queued version of a set and does not acknowledge newer edits', () => {
    cacheWorkout(userId, workout);
    const firstVersion = {
      sessionExerciseId: 'session-exercise-1',
      setNumber: 1,
      weightKg: 80,
      reps: 10,
      rir: 2,
    };
    const latestVersion = { ...firstVersion, reps: 11 };

    queueWorkoutSet(userId, workout, firstVersion);
    queueWorkoutSet(userId, workout, latestVersion);
    acknowledgeWorkoutSet(userId, firstVersion);

    expect(readCachedWorkout(userId)?.pendingSets).toEqual([latestVersion]);

    acknowledgeWorkoutSet(userId, latestVersion);
    expect(readCachedWorkout(userId)?.pendingSets).toEqual([]);
  });

  it('preserves queued changes until completion is synchronized', () => {
    const queuedSet = {
      sessionExerciseId: 'session-exercise-1',
      setNumber: 1,
      weightKg: 80,
      reps: 10,
      rir: 2,
    };
    queueWorkoutSet(userId, workout, queuedSet);
    queueWorkoutCompletion(userId, { ...workout, status: 'completed' });

    expect(readCachedWorkout(userId)).toMatchObject({
      pendingSets: [queuedSet],
      pendingCompletion: true,
    });

    clearCachedWorkout(userId);
    expect(readCachedWorkout(userId)).toBeNull();
  });
});
