import { Workout } from './api';
import { UnitPreference } from './units';

export type QueuedWorkoutSet = {
  sessionExerciseId: string;
  setNumber: number;
  weightKg: number | null;
  reps: number;
  rir: number | null;
};

export type CachedWorkout = {
  workout: Workout;
  pendingSets: QueuedWorkoutSet[];
  pendingCompletion: boolean;
};

function storageKey(userId: string) {
  return `grindnsharpen.offline-workout.${userId}`;
}

function unitPreferenceKey(userId: string) {
  return `grindnsharpen.unit-preference.${userId}`;
}

export function readCachedUnitPreference(userId: string): UnitPreference | null {
  const value = localStorage.getItem(unitPreferenceKey(userId));
  return value === 'kg' || value === 'lb' ? value : null;
}

export function cacheUnitPreference(userId: string, preference: UnitPreference) {
  localStorage.setItem(unitPreferenceKey(userId), preference);
}

function isWorkout(value: unknown): value is Workout {
  return typeof value === 'object'
    && value !== null
    && 'id' in value
    && typeof value.id === 'string'
    && 'status' in value
    && ['in_progress', 'completed', 'cancelled'].includes(String(value.status))
    && 'exercises' in value
    && Array.isArray(value.exercises);
}

function isQueuedSet(value: unknown): value is QueuedWorkoutSet {
  return typeof value === 'object'
    && value !== null
    && 'sessionExerciseId' in value
    && typeof value.sessionExerciseId === 'string'
    && 'setNumber' in value
    && Number.isInteger(value.setNumber)
    && 'weightKg' in value
    && (value.weightKg === null || typeof value.weightKg === 'number')
    && 'reps' in value
    && Number.isInteger(value.reps)
    && 'rir' in value
    && (value.rir === null || Number.isInteger(value.rir));
}

export function readCachedWorkout(userId: string): CachedWorkout | null {
  const key = storageKey(userId);
  const value = localStorage.getItem(key);
  if (!value) return null;

  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed !== 'object'
      || parsed === null
      || !('workout' in parsed)
      || !('pendingSets' in parsed)
      || !('pendingCompletion' in parsed)
      || !Array.isArray(parsed.pendingSets)
      || !parsed.pendingSets.every(isQueuedSet)
      || typeof parsed.pendingCompletion !== 'boolean'
      || !isWorkout(parsed.workout)
    ) {
      throw new Error('Saved offline workout has an invalid format.');
    }

    return parsed as CachedWorkout;
  } catch (error) {
    if (error instanceof SyntaxError) {
      throw new Error('Saved offline workout could not be read. It has not been removed.');
    }
    throw error;
  }
}

export function writeCachedWorkout(userId: string, cached: CachedWorkout) {
  localStorage.setItem(storageKey(userId), JSON.stringify(cached));
}

export function cacheWorkout(userId: string, workout: Workout) {
  const current = readCachedWorkout(userId);
  writeCachedWorkout(userId, {
    workout,
    pendingSets: current?.pendingSets ?? [],
    pendingCompletion: current?.pendingCompletion ?? false,
  });
}

export function queueWorkoutSet(
  userId: string,
  workout: Workout,
  set: QueuedWorkoutSet
) {
  const current = readCachedWorkout(userId);
  const pendingSets = current?.pendingSets ?? [];
  const matchingIndex = pendingSets.findIndex((queued) =>
    queued.sessionExerciseId === set.sessionExerciseId
    && queued.setNumber === set.setNumber
  );
  const nextSets = [...pendingSets];
  if (matchingIndex === -1) nextSets.push(set);
  else nextSets[matchingIndex] = set;

  writeCachedWorkout(userId, {
    workout,
    pendingSets: nextSets,
    pendingCompletion: current?.pendingCompletion ?? false,
  });
}

export function acknowledgeWorkoutSet(userId: string, set: QueuedWorkoutSet) {
  const current = readCachedWorkout(userId);
  if (!current) return null;

  const pendingSets = current.pendingSets.filter((queued) => {
    const sameSet = queued.sessionExerciseId === set.sessionExerciseId
      && queued.setNumber === set.setNumber;
    const sameValues = queued.weightKg === set.weightKg
      && queued.reps === set.reps
      && queued.rir === set.rir;
    return !sameSet || !sameValues;
  });
  const next = { ...current, pendingSets };
  writeCachedWorkout(userId, next);
  return next;
}

export function queueWorkoutCompletion(userId: string, workout: Workout) {
  const current = readCachedWorkout(userId);
  writeCachedWorkout(userId, {
    workout,
    pendingSets: current?.pendingSets ?? [],
    pendingCompletion: true,
  });
}

export function clearCachedWorkout(userId: string) {
  localStorage.removeItem(storageKey(userId));
}
