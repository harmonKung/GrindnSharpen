import { FormEvent, KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import {
  AuthUser,
  Profile,
  Routine,
  Workout,
  WorkoutHistoryItem,
  completeWorkout,
  configureAuthSession,
  deleteWorkout,
  generateRoutine,
  getMe,
  getProfile,
  getRoutine,
  getWorkout,
  listRoutines,
  listWorkoutHistory,
  logWorkoutSet,
  login,
  logoutSession,
  register,
  startWorkout,
  updateProfile,
} from './api';
import { WorkoutHistory, WorkoutLogger } from './components/WorkoutLogger';
import { ProgressDashboard } from './components/ProgressDashboard';
import { TrainingCalendar } from './components/TrainingCalendar';
import {
  CachedWorkout,
  QueuedWorkoutSet,
  acknowledgeWorkoutSet,
  cacheUnitPreference,
  cacheWorkout,
  clearCachedWorkout,
  queueWorkoutCompletion,
  queueWorkoutSet,
  readCachedWorkout,
  readCachedUnitPreference,
} from './offlineWorkout';
import { UnitPreference, formatWeight, fromKilograms, toKilograms } from './units';

type AuthMode = 'login' | 'register';
type MainView = 'profile' | 'routine' | 'progress';

const mainViews: MainView[] = ['profile', 'routine', 'progress'];

type Session = {
  accessToken: string;
  refreshToken: string;
  userId?: string;
};

const sessionKey = 'grindnsharpen.session';

const defaultProfile: Partial<Profile> = {
  displayName: '',
  experienceLevel: 'beginner',
  primaryGoal: 'build_muscle',
  bodyWeightKg: '',
  heightCm: '',
  daysPerWeek: 4,
  sessionDurationMin: 60,
  equipment: ['gym_full'],
  unitPreference: 'kg',
  physiqueArchetype: 'lean_aesthetic',
  limitations: '',
};

function numberOrUndefined(value: Profile[keyof Profile]) {
  if (value === '' || value === null || value === undefined) {
    return undefined;
  }

  const numberValue = Number(value);
  return Number.isNaN(numberValue) ? undefined : numberValue;
}

function removeBlankFields(profile: Partial<Profile>) {
  return Object.fromEntries(
    Object.entries(profile).filter(([, value]) => {
      if (value === null || value === undefined || value === '') {
        return false;
      }

      if (Array.isArray(value)) {
        return value.length > 0;
      }

      return true;
    })
  ) as Partial<Profile>;
}

function buildProfilePayload(profile: Partial<Profile>) {
  return removeBlankFields({
    ...profile,
    bodyWeightKg: numberOrUndefined(profile.bodyWeightKg),
    heightCm: numberOrUndefined(profile.heightCm),
    bodyFatPct: numberOrUndefined(profile.bodyFatPct),
    targetWeightKg: numberOrUndefined(profile.targetWeightKg),
    targetBodyFatPct: numberOrUndefined(profile.targetBodyFatPct),
    daysPerWeek: numberOrUndefined(profile.daysPerWeek),
    sessionDurationMin: numberOrUndefined(profile.sessionDurationMin),
  });
}

function withLoggedSet(workout: Workout, queuedSet: QueuedWorkoutSet): Workout {
  return {
    ...workout,
    exercises: workout.exercises.map((exercise) => {
      if (exercise.id !== queuedSet.sessionExerciseId) return exercise;

      const currentSet = exercise.sets.find(
        (set) => set.setType === 'working' && set.setNumber === queuedSet.setNumber
      );
      const nextSet = {
        id: currentSet?.id ?? `offline-${exercise.id}-${queuedSet.setNumber}`,
        setNumber: queuedSet.setNumber,
        setType: 'working' as const,
        weightKg: queuedSet.weightKg,
        reps: queuedSet.reps,
        rir: queuedSet.rir,
        rpe: null,
        isCompleted: true,
        completedAt: new Date().toISOString(),
        notes: null,
      };

      return {
        ...exercise,
        sets: currentSet
          ? exercise.sets.map((set) => (
            set.id === currentSet.id ? nextSet : set
          ))
          : [...exercise.sets, nextSet],
      };
    }),
  };
}

function isNetworkError(error: unknown) {
  return !navigator.onLine || error instanceof TypeError;
}

function getPendingSyncCount(cached: CachedWorkout | null) {
  if (!cached) return 0;
  return cached.pendingSets.length + Number(cached.pendingCompletion);
}

function readSession(): Session | null {
  const raw = localStorage.getItem(sessionKey);
  if (!raw) return null;

  try {
    return JSON.parse(raw) as Session;
  } catch {
    localStorage.removeItem(sessionKey);
    return null;
  }
}

function App() {
  const [mode, setMode] = useState<AuthMode>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [session, setSession] = useState<Session | null>(() => readSession());
  const [user, setUser] = useState<AuthUser | null>(null);
  const [profile, setProfile] = useState<Partial<Profile>>(defaultProfile);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [loginLoading, setLoginLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [routine, setRoutine] = useState<Routine | null>(null);
  const [activeDayIndex, setActiveDayIndex] = useState(0);
  const [activeWorkout, setActiveWorkout] = useState<Workout | null>(null);
  const [workoutScreenOpen, setWorkoutScreenOpen] = useState(false);
  const [workoutHistory, setWorkoutHistory] = useState<WorkoutHistoryItem[]>([]);
  const [workoutLoading, setWorkoutLoading] = useState(false);
  const [isOnline, setIsOnline] = useState(() => navigator.onLine);
  const [pendingSyncCount, setPendingSyncCount] = useState(0);
  const [syncingOfflineWork, setSyncingOfflineWork] = useState(false);
  const [offlineSyncError, setOfflineSyncError] = useState('');
  const [offlineSyncRetry, setOfflineSyncRetry] = useState(0);
  const [mainView, setMainView] = useState<MainView>('profile');
  const [editingProfile, setEditingProfile] = useState(false);
  const [profileBeforeEdit, setProfileBeforeEdit] = useState<Partial<Profile> | null>(null);
  const [profileScheduleRevision, setProfileScheduleRevision] = useState(0);
  const syncInFlight = useRef(false);

  const isSignedIn = !!session?.accessToken;

  function readSavedWorkout(userId: string) {
    try {
      return readCachedWorkout(userId);
    } catch (savedWorkoutError) {
      const reason = savedWorkoutError instanceof Error
        ? savedWorkoutError.message
        : 'Saved offline workout could not be read.';
      setOfflineSyncError(reason);
      setError(reason);
      return null;
    }
  }

  useEffect(() => configureAuthSession({
    getRefreshToken: () => readSession()?.refreshToken ?? null,
    onRefreshed: (tokens) => {
      const refreshedSession = { ...tokens, userId: readSession()?.userId };
      localStorage.setItem(sessionKey, JSON.stringify(refreshedSession));
      setSession(refreshedSession);
    },
    onExpired: () => {
      clearSession();
      setError('Your session expired. Please log in again.');
    },
  }), []);

  useEffect(() => {
    if (!message && !error) return;

    const timeout = window.setTimeout(() => {
      setMessage('');
      setError('');
    }, 800);

    return () => window.clearTimeout(timeout);
  }, [message, error]);

  const profileCompleteScore = useMemo(() => {
    const fields = [
      profile.displayName,
      profile.experienceLevel,
      profile.primaryGoal,
      profile.bodyWeightKg,
      profile.heightCm,
      profile.daysPerWeek,
      profile.sessionDurationMin,
      profile.equipment?.length,
    ];
    const complete = fields.filter(Boolean).length;
    return Math.round((complete / fields.length) * 100);
  }, [profile]);

  useEffect(() => {
    if (!session?.accessToken) return;

    async function loadSession() {
      if (session?.userId) {
        const cached = readSavedWorkout(session.userId);
        setPendingSyncCount(getPendingSyncCount(cached));
        const unitPreference = readCachedUnitPreference(session.userId);
        if (unitPreference) {
          setProfile((current) => ({ ...current, unitPreference }));
        }
        if (cached?.workout.status === 'in_progress') {
          setActiveWorkout(cached.workout);
          setWorkoutScreenOpen(true);
        }
      }

      try {
        const me = await getMe(session!.accessToken);

        setUser({ id: me.id, email: me.email, createdAt: me.createdAt });
        if (session!.userId !== me.id) {
          const updatedSession = { ...session!, userId: me.id };
          localStorage.setItem(sessionKey, JSON.stringify(updatedSession));
          setSession(updatedSession);
        }

        const cached = readSavedWorkout(me.id);
        setPendingSyncCount(getPendingSyncCount(cached));
        const cachedUnitPreference = readCachedUnitPreference(me.id);
        if (cachedUnitPreference) {
          setProfile((current) => ({ ...current, unitPreference: cachedUnitPreference }));
        }
        if (cached?.workout.status === 'in_progress') {
          setActiveWorkout(cached.workout);
          setWorkoutScreenOpen(true);
        }

        const [currentProfile, routineList, history] = await Promise.all([
          getProfile(session!.accessToken),
          listRoutines(session!.accessToken),
          listWorkoutHistory(session!.accessToken),
        ]);
        cacheUnitPreference(me.id, currentProfile.unitPreference ?? 'kg');
        setProfile({
          ...defaultProfile,
          ...currentProfile,
          bodyWeightKg: currentProfile.bodyWeightKg ?? '',
          heightCm: currentProfile.heightCm ?? '',
          bodyFatPct: currentProfile.bodyFatPct ?? '',
          limitations: currentProfile.limitations ?? '',
          equipment: currentProfile.equipment?.length ? currentProfile.equipment : ['gym_full'],
        });

        if (routineList.routines.length > 0) {
          const latest = await getRoutine(session!.accessToken, routineList.routines[0].id);
          setRoutine(latest.routine);
          setActiveDayIndex(0);
        }

        setWorkoutHistory(history.workouts);
        const inProgress = history.workouts.find((workout) => workout.status === 'in_progress');
        if (inProgress) {
          if (cached?.workout.id === inProgress.id) {
            if (cached.workout.status === 'in_progress') {
              setActiveWorkout(cached.workout);
              setWorkoutScreenOpen(!!cached.pendingSets.length || !navigator.onLine);
            }
          } else {
            const currentWorkout = await getWorkout(session!.accessToken, inProgress.id);
            setActiveWorkout(currentWorkout.workout);
            cacheWorkout(me.id, currentWorkout.workout);
            setWorkoutScreenOpen(false);
          }
        } else if (!cached || cached.workout.status !== 'in_progress') {
          setActiveWorkout(null);
        }
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Could not load your session');
      } finally {
        setLoginLoading(false);
      }
    }

    loadSession();
  }, [session]);

  useEffect(() => {
    function updateOnlineStatus() {
      setIsOnline(navigator.onLine);
    }

    window.addEventListener('online', updateOnlineStatus);
    window.addEventListener('offline', updateOnlineStatus);
    return () => {
      window.removeEventListener('online', updateOnlineStatus);
      window.removeEventListener('offline', updateOnlineStatus);
    };
  }, []);

  async function handleAuth(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setLoading(true);
    setError('');
    setMessage('');

    try {
      const response = mode === 'login'
        ? await login(email, password)
        : await register(email, password);

      const nextSession = {
        accessToken: response.accessToken,
        refreshToken: response.refreshToken,
        userId: response.user.id,
      };

      localStorage.setItem(sessionKey, JSON.stringify(nextSession));
      setSession(nextSession);
      setUser(response.user);
      setLoginLoading(true);
      setMessage(mode === 'login' ? 'Signed in.' : 'Account created.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed');
    } finally {
      setLoading(false);
    }
  }

  async function handleProfileSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!session?.accessToken) return;

    const previousDaysPerWeek = profileBeforeEdit?.daysPerWeek;
    setLoading(true);
    setError('');
    setMessage('');

    try {
      const payload = buildProfilePayload(profile);
      const response = await updateProfile(session.accessToken, payload);
      if (user?.id && response.profile.unitPreference) {
        cacheUnitPreference(user.id, response.profile.unitPreference);
      }
      const scheduleChanged = previousDaysPerWeek !== response.profile.daysPerWeek;
      setProfile({ ...profile, ...response.profile });
      setEditingProfile(false);
      setProfileBeforeEdit(null);
      setMessage('Profile saved.');
      if (scheduleChanged && routine) {
        setGenerating(true);
        try {
          const routineResponse = await generateRoutine(session.accessToken);
          setRoutine(routineResponse.routine);
          setActiveDayIndex(0);
          setMessage('Profile and routine updated.');
        } catch (err) {
          const reason = err instanceof Error ? err.message : 'Could not generate an updated routine';
          setError(`Profile saved, but the routine could not be updated: ${reason}`);
        } finally {
          setGenerating(false);
          setProfileScheduleRevision((revision) => revision + 1);
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save profile');
    } finally {
      setLoading(false);
    }
  }

  async function handleGenerateRoutine() {
    if (!session?.accessToken) return;

    setGenerating(true);
    setError('');
    setMessage('');

    try {
      const profileResponse = await updateProfile(session.accessToken, buildProfilePayload(profile));
      if (user?.id && profileResponse.profile.unitPreference) {
        cacheUnitPreference(user.id, profileResponse.profile.unitPreference);
      }
      if (profile.daysPerWeek !== profileResponse.profile.daysPerWeek) {
        setProfileScheduleRevision((revision) => revision + 1);
      }
      setProfile({ ...profile, ...profileResponse.profile });
      const response = await generateRoutine(session.accessToken);
      setRoutine(response.routine);
      setActiveDayIndex(0);
      setProfileScheduleRevision((revision) => revision + 1);
      setMessage('New routine generated.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not generate routine');
    } finally {
      setGenerating(false);
    }
  }

  async function refreshWorkoutHistory(accessToken: string) {
    const history = await listWorkoutHistory(accessToken);
    setWorkoutHistory(history.workouts);
  }

  async function handleStartWorkout(routineDayId: string) {
    if (!session?.accessToken) return;
    const userId = session.userId ?? user?.id;
    if (!userId) {
      setError('Your account is not ready to start a workout.');
      return;
    }

    setWorkoutLoading(true);
    setError('');
    setMessage('');

    try {
      const response = await startWorkout(session.accessToken, routineDayId);
      cacheWorkout(userId, response.workout);
      setPendingSyncCount(0);
      setActiveWorkout(response.workout);
      setWorkoutScreenOpen(true);
      await refreshWorkoutHistory(session.accessToken);
      setMessage('Workout started.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start workout');
    } finally {
      setWorkoutLoading(false);
    }
  }

  async function handleLogSet(
    sessionExerciseId: string,
    setNumber: number,
    draft: { weightKg: string; reps: string; rir: string }
  ) {
    if (!session?.accessToken || !activeWorkout) return;

    const userId = session.userId ?? user?.id;
    if (!userId) throw new Error('Your account is not ready to save this workout.');
    const accountId = userId;
    const workoutToUpdate = activeWorkout;

    setError('');
    const queuedSet: QueuedWorkoutSet = {
      sessionExerciseId,
      setNumber,
      weightKg: toKilograms(draft.weightKg, profile.unitPreference ?? 'kg'),
      reps: Number(draft.reps),
      rir: draft.rir === '' ? null : Number(draft.rir),
    };

    function saveLocally() {
      const updatedWorkout = withLoggedSet(workoutToUpdate, queuedSet);
      queueWorkoutSet(accountId, updatedWorkout, queuedSet);
      setActiveWorkout(updatedWorkout);
      setPendingSyncCount(getPendingSyncCount(readCachedWorkout(accountId)));
      setMessage('Set saved on this device. It will sync when you are back online.');
    }

    const cachedBeforeSave = readCachedWorkout(accountId);
    if (
      !navigator.onLine
      || syncInFlight.current
      || (cachedBeforeSave?.pendingSets.length ?? 0) > 0
    ) {
      saveLocally();
      return;
    }

    try {
      await logWorkoutSet(session.accessToken, activeWorkout.id, {
        sessionExerciseId,
        setNumber,
        weightKg: queuedSet.weightKg,
        reps: queuedSet.reps,
        rir: queuedSet.rir,
      });
      const refreshed = await getWorkout(session.accessToken, activeWorkout.id);
      setActiveWorkout(refreshed.workout);
      cacheWorkout(accountId, refreshed.workout);
      setMessage('Set logged.');
    } catch (err) {
      if (isNetworkError(err)) {
        saveLocally();
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not log set');
      throw err;
    }
  }

  async function handleCompleteWorkout() {
    if (!session?.accessToken || !activeWorkout) return;

    const userId = session.userId ?? user?.id;
    if (!userId) throw new Error('Your account is not ready to save this workout.');

    setError('');
    const existingCache = readCachedWorkout(userId);
    const completeLocally = () => {
      const completedLocally = {
        ...activeWorkout,
        status: 'completed' as const,
        completedAt: new Date().toISOString(),
      };
      queueWorkoutCompletion(userId, completedLocally);
      setPendingSyncCount(getPendingSyncCount(readCachedWorkout(userId)));
      setActiveWorkout(null);
      setWorkoutScreenOpen(false);
      setMessage('Workout saved on this device. It will sync when you are back online.');
    };

    if (
      !navigator.onLine
      || syncInFlight.current
      || (existingCache?.pendingSets.length ?? 0) > 0
    ) {
      completeLocally();
      return;
    }

    try {
      await completeWorkout(session.accessToken, activeWorkout.id);
      clearCachedWorkout(userId);
      setActiveWorkout(null);
      setWorkoutScreenOpen(false);
      await refreshWorkoutHistory(session.accessToken);
      setMessage('Workout completed.');
    } catch (err) {
      if (isNetworkError(err)) {
        completeLocally();
        return;
      }
      setError(err instanceof Error ? err.message : 'Could not complete workout');
      throw err;
    }
  }

  useEffect(() => {
    const userId = session?.userId;
    const accessToken = session?.accessToken;
    if (!isOnline || !userId || !accessToken || syncInFlight.current) return;

    void syncOfflineWorkout(userId, accessToken);

    async function syncOfflineWorkout(accountId: string, token: string) {
      if (syncInFlight.current) return;

      let cached: CachedWorkout | null;
      try {
        cached = readCachedWorkout(accountId);
      } catch (error) {
        setOfflineSyncError(error instanceof Error ? error.message : 'Saved offline workout could not be read.');
        return;
      }
      setPendingSyncCount(getPendingSyncCount(cached));
      if (!cached || getPendingSyncCount(cached) === 0) return;

      syncInFlight.current = true;
      setSyncingOfflineWork(true);
      setOfflineSyncError('');
      let syncFailed = false;

      try {
        while (true) {
          cached = readCachedWorkout(accountId);
          const queuedSet = cached?.pendingSets[0];
          if (!cached || !queuedSet) break;

          await logWorkoutSet(token, cached.workout.id, queuedSet);
          const next = acknowledgeWorkoutSet(accountId, queuedSet);
          setPendingSyncCount(getPendingSyncCount(next));
        }

        cached = readCachedWorkout(accountId);
        if (!cached) return;

        if (cached.pendingCompletion) {
          try {
            await completeWorkout(token, cached.workout.id);
          } catch (error) {
            const current = await getWorkout(token, cached.workout.id);
            if (current.workout.status !== 'completed') throw error;
          }
          clearCachedWorkout(accountId);
          setPendingSyncCount(0);
          setActiveWorkout((current) => (
            current?.id === cached?.workout.id ? null : current
          ));
          setWorkoutScreenOpen(false);
          try {
            await refreshWorkoutHistory(token);
          } catch (error) {
            setError(error instanceof Error ? error.message : 'Workout synced, but history could not be refreshed.');
          }
        } else {
          const refreshed = await getWorkout(token, cached.workout.id);
          const latest = readCachedWorkout(accountId);
          if (!latest?.pendingCompletion) {
            cacheWorkout(accountId, refreshed.workout);
          }
          setPendingSyncCount(getPendingSyncCount(latest));
          setActiveWorkout((current) => (
            current?.id === refreshed.workout.id
              ? latest?.pendingCompletion ? latest.workout : refreshed.workout
              : current
          ));
        }
      } catch (error) {
        syncFailed = true;
        setOfflineSyncError(error instanceof Error ? error.message : 'Could not sync offline workout changes.');
      } finally {
        syncInFlight.current = false;
        setSyncingOfflineWork(false);
        if (!syncFailed && pendingSyncCount > 0) {
          setOfflineSyncRetry((retry) => retry + 1);
        }
      }
    }

  }, [isOnline, offlineSyncRetry, pendingSyncCount, session?.accessToken, session?.userId]);

  async function handleDeleteWorkout(workoutId: string) {
    if (!session?.accessToken) return;

    setError('');
    try {
      await deleteWorkout(session.accessToken, workoutId);
      if (activeWorkout?.id === workoutId) {
        setActiveWorkout(null);
        setWorkoutScreenOpen(false);
      }
      await refreshWorkoutHistory(session.accessToken);
      setMessage('Workout deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not delete workout');
      throw err;
    }
  }

  function clearSession() {
    localStorage.removeItem(sessionKey);
    setSession(null);
    setUser(null);
    setProfile(defaultProfile);
    setRoutine(null);
    setActiveDayIndex(0);
    setActiveWorkout(null);
    setWorkoutScreenOpen(false);
    setWorkoutHistory([]);
    setPendingSyncCount(0);
    setOfflineSyncError('');
    setMainView('profile');
    setEditingProfile(false);
    setProfileBeforeEdit(null);
    setProfileScheduleRevision(0);
    setMessage('');
    setError('');
  }

  function handleLogout() {
    const refreshToken = readSession()?.refreshToken;
    clearSession();
    if (refreshToken) {
      void logoutSession(refreshToken).catch(() => undefined);
    }
  }

  function handleMainTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentView: MainView) {
    const currentIndex = mainViews.indexOf(currentView);
    let nextIndex = currentIndex;

    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % mainViews.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + mainViews.length) % mainViews.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = mainViews.length - 1;
    if (nextIndex === currentIndex) return;

    event.preventDefault();
    const nextView = mainViews[nextIndex];
    setMainView(nextView);
    window.requestAnimationFrame(() => document.getElementById(`main-tab-${nextView}`)?.focus());
  }

  return (
    <main className={`app-shell${isSignedIn ? ' app-shell-signed-in' : ''}`}>
      {loginLoading && <ForgeLoadingScreen />}
      <a className="skip-link" href="#main-content">Skip to main content</a>
      <section className="brand-panel">
        <div>
          <h1 className="brand-title">GrindnSharpen</h1>
          <p className="hero-line">Build a profile your training plan can actually use.</p>
          <p className="lede">
            Capture the training basics now: goal, body stats, schedule, equipment, and target look.
          </p>
        </div>

        <div className="status-strip">
          <div>
            <strong>{isSignedIn ? 'Signed in' : 'Guest'}</strong>
            <span>{user?.email ?? 'Connect your account'}</span>
          </div>
          <div>
            <strong>{profileCompleteScore}%</strong>
            <span>Profile ready</span>
          </div>
        </div>
      </section>

      {!isSignedIn ? (
        <section className="work-panel auth-panel" id="main-content">
          <div className="panel-heading">
            <h2>{mode === 'login' ? 'Log in' : 'Create account'}</h2>
            <button
              className="ghost-button"
              type="button"
              onClick={() => setMode(mode === 'login' ? 'register' : 'login')}
            >
              {mode === 'login' ? 'Register' : 'Log in'}
            </button>
          </div>

          <form onSubmit={handleAuth} className="form-grid">
            <label>
              Email
              <input
                type="email"
                autoComplete="email"
                value={email}
                onChange={(event) => setEmail(event.target.value)}
                required
              />
            </label>

            <label>
              Password
              <span className="password-field">
                <input
                  type={showPassword ? 'text' : 'password'}
                  autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  minLength={8}
                  required
                />
                <button
                  type="button"
                  className="password-toggle"
                  aria-label={showPassword ? 'Hide password' : 'Show password'}
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((current) => !current)}
                >
                  {showPassword ? <EyeOffIcon /> : <EyeIcon />}
                </button>
              </span>
            </label>

            <button className="primary-button" disabled={loading}>
              {loading ? 'Working...' : mode === 'login' ? 'Log in' : 'Create account'}
            </button>
          </form>

          <Feedback message={message} error={error} />
        </section>
      ) : activeWorkout && workoutScreenOpen ? (
        <section className="work-panel workout-page" id="main-content">
          <WorkoutLogger
            workout={activeWorkout}
            unitPreference={profile.unitPreference ?? 'kg'}
            onLogSet={handleLogSet}
            onComplete={handleCompleteWorkout}
            onExit={() => setWorkoutScreenOpen(false)}
            isOnline={isOnline}
            pendingSyncCount={pendingSyncCount}
            syncingOfflineWork={syncingOfflineWork}
            offlineSyncError={offlineSyncError}
            onRetrySync={() => {
              setOfflineSyncError('');
              setOfflineSyncRetry((retry) => retry + 1);
            }}
          />
        </section>
      ) : (
        <section className="work-panel" id="main-content">
          <div className="panel-heading">
            <div>
              <h2>GrindnSharpen</h2>
              <p>{user?.email}</p>
            </div>
            <Feedback message={message} error={error} />
            {(!isOnline || pendingSyncCount > 0 || offlineSyncError) && (
              <p className="offline-workout-status" role="status">
                {!isOnline
                  ? 'Offline. Saved workout changes will sync when you reconnect.'
                  : syncingOfflineWork
                    ? 'Syncing saved workout changes…'
                    : offlineSyncError
                      ? offlineSyncError
                    : pendingSyncCount > 0
                      ? `${pendingSyncCount} workout change${pendingSyncCount === 1 ? '' : 's'} waiting to sync.`
                      : ''}
                {isOnline && offlineSyncError && (
                  <button
                    type="button"
                    className="offline-retry-button"
                    onClick={() => {
                      setOfflineSyncError('');
                      setOfflineSyncRetry((retry) => retry + 1);
                    }}
                  >
                    Retry sync
                  </button>
                )}
              </p>
            )}
            <button className="ghost-button" type="button" onClick={handleLogout}>
              Log out
            </button>
          </div>

          <div className="dashboard-grid">
          {!editingProfile && (
            <section className="dashboard-card profile-dashboard-card" aria-labelledby="dashboard-profile-title">
              <div className="profile-summary-heading">
                <div><p className="section-label">Your details</p><h2 id="dashboard-profile-title">{profile.displayName || 'Training profile'}</h2></div>
                <button className="secondary-button" type="button" onClick={() => {
                  setProfileBeforeEdit({ ...profile, equipment: [...(profile.equipment ?? [])] });
                  setEditingProfile(true);
                }}>Edit profile</button>
              </div>
              <dl className="profile-info-grid">
                <div><dt>Experience</dt><dd>{profile.experienceLevel?.replace('_', ' ') || 'Not set'}</dd></div>
                <div><dt>Primary goal</dt><dd>{profile.primaryGoal?.replace(/_/g, ' ') || 'Not set'}</dd></div>
                <div><dt>Body weight</dt><dd>{formatWeight(profile.bodyWeightKg, profile.unitPreference ?? 'kg')}</dd></div>
                <div><dt>Height</dt><dd>{profile.heightCm ? `${profile.heightCm} cm` : 'Not set'}</dd></div>
                <div><dt>Training schedule</dt><dd>{profile.daysPerWeek ?? '-'} days / {profile.sessionDurationMin ?? '-'} min</dd></div>
                <div><dt>Target physique</dt><dd>{profile.physiqueArchetype?.replace(/_/g, ' ') || 'Not set'}</dd></div>
                <div><dt>Display units</dt><dd>{profile.unitPreference === 'lb' ? 'Pounds (lb)' : 'Kilograms (kg)'}</dd></div>
                <div className="wide"><dt>Limitations</dt><dd>{profile.limitations || 'None listed'}</dd></div>
              </dl>
            </section>
          )}

          {editingProfile && (
          <form onSubmit={handleProfileSubmit} className="profile-grid dashboard-card dashboard-profile-card" aria-labelledby="dashboard-profile-title">
            <label>
              Display name
              <input
                value={profile.displayName ?? ''}
                onChange={(event) => setProfile({ ...profile, displayName: event.target.value })}
              />
            </label>

            <label>
              Experience
              <select
                value={profile.experienceLevel ?? 'beginner'}
                onChange={(event) => setProfile({ ...profile, experienceLevel: event.target.value })}
              >
                <option value="beginner">Beginner</option>
                <option value="intermediate">Intermediate</option>
                <option value="advanced">Advanced</option>
              </select>
            </label>

            <label>
              Primary goal
              <select
                value={profile.primaryGoal ?? 'build_muscle'}
                onChange={(event) => setProfile({ ...profile, primaryGoal: event.target.value })}
              >
                <option value="build_muscle">Build muscle</option>
                <option value="lose_fat">Lose fat</option>
                <option value="recomp">Recomp</option>
                <option value="strength">Strength</option>
                <option value="endurance">Endurance</option>
                <option value="general_fitness">General fitness</option>
              </select>
            </label>

            <label>
              Body weight {profile.unitPreference ?? 'kg'}
              <input
                type="number"
                min={profile.unitPreference === 'lb' ? 44 : 20}
                max={profile.unitPreference === 'lb' ? 1102 : 500}
                step="0.1"
                value={fromKilograms(profile.bodyWeightKg, profile.unitPreference ?? 'kg')}
                onChange={(event) => setProfile({
                  ...profile,
                  bodyWeightKg: toKilograms(event.target.value, profile.unitPreference ?? 'kg') ?? '',
                })}
              />
            </label>

            <label>
              Display units
              <select
                value={profile.unitPreference ?? 'kg'}
                onChange={(event) => setProfile({ ...profile, unitPreference: event.target.value as UnitPreference })}
              >
                <option value="kg">Kilograms (kg)</option>
                <option value="lb">Pounds (lb)</option>
              </select>
            </label>

            <label>
              Height cm
              <input
                type="number"
                min="50"
                max="300"
                value={profile.heightCm ?? ''}
                onChange={(event) => setProfile({ ...profile, heightCm: event.target.value })}
              />
            </label>

            <label>
              Days per week
              <input
                type="number"
                min="1"
                max="7"
                value={profile.daysPerWeek ?? 4}
                onChange={(event) => setProfile({ ...profile, daysPerWeek: Number(event.target.value) })}
              />
            </label>

            <label>
              Session minutes
              <input
                type="number"
                min="20"
                max="180"
                value={profile.sessionDurationMin ?? 60}
                onChange={(event) => setProfile({ ...profile, sessionDurationMin: Number(event.target.value) })}
              />
            </label>

            <label>
              Target physique
              <select
                value={profile.physiqueArchetype ?? 'lean_aesthetic'}
                onChange={(event) => setProfile({ ...profile, physiqueArchetype: event.target.value })}
              >
                <option value="lean_aesthetic">Lean aesthetic</option>
                <option value="bodybuilder">Bodybuilder</option>
                <option value="athletic">Athletic</option>
                <option value="powerlifter">Powerlifter</option>
                <option value="functional">Functional</option>
              </select>
            </label>

            <label className="wide">
              Limitations
              <textarea
                value={profile.limitations ?? ''}
                onChange={(event) => setProfile({ ...profile, limitations: event.target.value })}
                rows={4}
              />
            </label>

            <div className="wide actions-row">
              <button className="primary-button" disabled={loading}>
                {loading ? 'Saving...' : 'Save profile'}
              </button>
              <button className="ghost-button" type="button" onClick={() => {
                if (profileBeforeEdit) setProfile(profileBeforeEdit);
                setEditingProfile(false);
                setProfileBeforeEdit(null);
              }}>Cancel</button>
            </div>
          </form>
          )}

          <section className="dashboard-card calendar-dashboard-card">
            <TrainingCalendar
              accessToken={session.accessToken}
              routine={routine}
              profileDaysPerWeek={profile.daysPerWeek}
              scheduleRevision={profileScheduleRevision}
              preferredDays={profile.preferredDays}
              onStartWorkout={handleStartWorkout}
            />
          </section>

          <section className="routine-workspace dashboard-card routine-dashboard-card" aria-labelledby="dashboard-routine-title">
              {routine && routine.daysPerWeek !== profile.daysPerWeek && (
                <p className="routine-schedule-notice" role="status">
                  Your profile is set to {profile.daysPerWeek} training days per week, but this routine has {routine.daysPerWeek}.
                  Update the routine to match.
                </p>
              )}
              <div className="routine-controls">
                <div>
                  <p className="section-label">Routine setup</p>
                  <h2 id="dashboard-routine-title">{routine ? 'Current routine' : 'Build your routine'}</h2>
                </div>
                <div className="routine-generator-controls">
                  <label>
                    Equipment
                    <select
                      value={profile.equipment?.[0] ?? 'gym_full'}
                      onChange={(event) => setProfile({ ...profile, equipment: [event.target.value] })}
                    >
                      <option value="gym_full">Full gym</option>
                      <option value="gym_basic">Basic gym</option>
                      <option value="home_dumbbells">Home dumbbells</option>
                      <option value="home_barbell">Home barbell</option>
                      <option value="resistance_bands">Resistance bands</option>
                      <option value="bodyweight_only">Bodyweight only</option>
                    </select>
                  </label>
                  <button className="secondary-button" type="button" disabled={generating} onClick={handleGenerateRoutine}>
                    {generating
                      ? 'Generating...'
                      : routine && routine.daysPerWeek !== profile.daysPerWeek
                        ? `Update routine to ${profile.daysPerWeek} days`
                        : routine ? 'Generate new routine' : 'Generate routine'}
                  </button>
                </div>
              </div>

              {routine ? (
                <RoutineView
                  routine={routine}
                  activeDayIndex={activeDayIndex}
                  onDayChange={setActiveDayIndex}
                  onStartWorkout={handleStartWorkout}
                  onResumeWorkout={() => setWorkoutScreenOpen(true)}
                  workoutLoading={workoutLoading}
                  hasActiveWorkout={!!activeWorkout}
                />
              ) : (
                <p className="routine-empty">Choose your equipment, then generate your first routine.</p>
              )}
            </section>

            <section className="dashboard-card progress-dashboard-card" aria-labelledby="dashboard-progress-title">
              <h2 className="dashboard-card-title" id="dashboard-progress-title">Health &amp; training</h2>
              <ProgressDashboard
                accessToken={session.accessToken}
                currentWeight={profile.bodyWeightKg}
                unitPreference={profile.unitPreference ?? 'kg'}
                onWeightLogged={(weightKg) => setProfile((current) => ({
                  ...current,
                  bodyWeightKg: weightKg ?? '',
                }))}
              />
              <WorkoutHistory workouts={workoutHistory} onDelete={handleDeleteWorkout} unitPreference={profile.unitPreference ?? 'kg'} />
            </section>
          </div>
        </section>
      )}
    </main>
  );
}

function ForgeLoadingScreen() {
  return (
    <div className="forge-loader" role="status" aria-live="polite" aria-label="Loading your forge">
      <div className="forge-loader-card">
        <p className="forge-loader-kicker">GrindnSharpen</p>
        <div className="forge-loader-scenes" aria-hidden="true">
          <svg className="forge-loader-scene forge-scene hammer-scene" viewBox="0 0 320 220">
            <path className="scene-table" d="M28 176h264v18H28z" />
            <path className="anvil" d="M91 151h138l-18 25H112zM112 176h99v13H112zM88 189h146v8H88z" />
            <path className="hot-metal" d="M130 143h60l8 10H122z" />
            <g className="hammer">
              <path className="hammer-handle" d="M174 50l12 7-54 87-12-7z" />
              <path className="hammer-head" d="M151 24h72l8 18-63 25-25-22z" />
            </g>
            <path className="impact-spark" d="M132 137l-17-17m25 14l-3-24m15 24l12-21m1 29l22-13" />
          </svg>

          <svg className="forge-loader-scene forge-scene metal-scene" viewBox="0 0 320 220">
            <path className="forge-mouth" d="M46 57h228v132H46z" />
            <path className="forge-opening" d="M76 88h168v101H76z" />
            <path className="forge-coal" d="M76 171h168v18H76z" />
            <g className="flames">
              <path d="M105 171c-18-25 16-35 1-61 27 13 13 31 34 43 2-30 31-29 27-62 25 27 5 48 29 80z" />
              <path d="M129 171c-8-18 10-20 8-38 17 14 4 24 19 38z" />
            </g>
            <g className="forge-metal">
              <path d="M18 105h98l18 18H37z" />
              <path d="M37 105h79l18 18H55z" />
            </g>
          </svg>

          <svg className="forge-loader-scene forge-scene quench-scene" viewBox="0 0 320 220">
            <path className="water" d="M28 133h264v68H28z" />
            <path className="water-line" d="M28 133c30-10 56 10 87 0s58 10 89 0 60 10 88 0" />
            <g className="blade">
              <path d="M160 18l25 92-25 30-25-30z" />
              <path d="M160 18l25 92-25 12z" />
            </g>
            <g className="steam">
              <path d="M105 128c-20-19 18-26-2-46m91 46c20-19-18-26 2-46" />
            </g>
          </svg>
        </div>
        <p className="forge-loader-title">Tempering your workspace</p>
        <div className="forge-loader-dots"><span /><span /><span /></div>
      </div>
    </div>
  );
}

function Feedback({ message, error }: { message: string; error: string }) {
  if (!message && !error) return null;

  return (
    <div
      className={error ? 'feedback toast error' : 'feedback toast'}
      role={error ? 'alert' : 'status'}
      aria-live="polite"
    >
      {error || message}
    </div>
  );
}

function EyeIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
      <path d="M2.5 12s3.5-6 9.5-6 9.5 6 9.5 6-3.5 6-9.5 6-9.5-6-9.5-6Z" />
      <circle cx="12" cy="12" r="3" />
    </svg>
  );
}

function EyeOffIcon() {
  return (
    <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
      <path d="M3 3l18 18" />
      <path d="M10.6 6.2A9.7 9.7 0 0 1 12 6c6 0 9.5 6 9.5 6a17.5 17.5 0 0 1-3 3.6" />
      <path d="M14.1 14.1A3 3 0 0 1 9.9 9.9" />
      <path d="M6.4 6.9C3.9 8.6 2.5 12 2.5 12s3.5 6 9.5 6c1.4 0 2.7-.3 3.8-.8" />
    </svg>
  );
}

function RoutineView({
  routine,
  activeDayIndex,
  onDayChange,
  onStartWorkout,
  onResumeWorkout,
  workoutLoading,
  hasActiveWorkout,
}: {
  routine: Routine;
  activeDayIndex: number;
  onDayChange: (index: number) => void;
  onStartWorkout: (routineDayId: string) => Promise<void>;
  onResumeWorkout: () => void;
  workoutLoading: boolean;
  hasActiveWorkout: boolean;
}) {
  const activeDay = routine.days[activeDayIndex] ?? routine.days[0];

  function handleDayTabKeyDown(event: KeyboardEvent<HTMLButtonElement>, currentIndex: number) {
    let nextIndex = currentIndex;
    if (event.key === 'ArrowRight') nextIndex = (currentIndex + 1) % routine.days.length;
    if (event.key === 'ArrowLeft') nextIndex = (currentIndex - 1 + routine.days.length) % routine.days.length;
    if (event.key === 'Home') nextIndex = 0;
    if (event.key === 'End') nextIndex = routine.days.length - 1;
    if (nextIndex === currentIndex) return;

    event.preventDefault();
    onDayChange(nextIndex);
    const nextDay = routine.days[nextIndex];
    window.requestAnimationFrame(() => document.getElementById(`routine-day-tab-${nextDay.id}`)?.focus());
  }

  if (!activeDay) return null;

  return (
    <section className="routine-section">
      <div className="routine-heading">
        <div>
          <p className="section-label">Current routine</p>
          <h2>{routine.name}</h2>
          <p className="training-legend"><strong>RIR</strong> = reps in reserve, or how many reps you could still do after a set.</p>
        </div>
        <div className="routine-meta">
          <span>{routine.daysPerWeek} days</span>
          <span>{routine.sessionDurationMin} min</span>
          <span>{routine.experienceLevel}</span>
          <span>{routine.generationSource === 'ai' ? 'AI generated' : 'Rules generated'}</span>
        </div>
      </div>

      <div className="day-tabs" role="tablist" aria-label="Routine days">
        {routine.days.map((day, index) => (
          <button
            key={day.id}
            id={`routine-day-tab-${day.id}`}
            type="button"
            role="tab"
            aria-selected={index === activeDayIndex}
            aria-controls="routine-day-panel"
            tabIndex={index === activeDayIndex ? 0 : -1}
            className={index === activeDayIndex ? 'day-tab active' : 'day-tab'}
            onClick={() => onDayChange(index)}
            onKeyDown={(event) => handleDayTabKeyDown(event, index)}
          >
            <span>Day {day.dayNumber}</span>
            <strong>{day.name}</strong>
          </button>
        ))}
      </div>

      <div
        id="routine-day-panel"
        role="tabpanel"
        aria-labelledby={`routine-day-tab-${activeDay.id}`}
        tabIndex={0}
      >
      <div className="day-summary">
        <div>
          <p className="section-label">Day {activeDay.dayNumber}</p>
          <h3>{activeDay.name}</h3>
        </div>
        <div className="day-actions">
          <p>{activeDay.focus.join(' / ')}</p>
          <button
            type="button"
            className="primary-button"
            disabled={workoutLoading}
            onClick={() => hasActiveWorkout ? onResumeWorkout() : onStartWorkout(activeDay.id)}
          >
            {hasActiveWorkout ? 'Resume workout' : workoutLoading ? 'Starting...' : 'Start workout'}
          </button>
        </div>
      </div>

      <div className="exercise-list">
        {activeDay.exercises.map((exercise) => (
          <div className="exercise-row" key={`${activeDay.id}-${exercise.order}`}>
            <span className="exercise-order">{exercise.order}</span>
            <div className="exercise-name">
              <strong>{exercise.name}</strong>
              <span>{exercise.primaryMuscle}</span>
            </div>
            <div className="exercise-prescription">
              <strong>{exercise.sets} x {exercise.repMin}-{exercise.repMax}</strong>
              <span>{exercise.targetRir} RIR</span>
            </div>
            <div className="exercise-rest">
              <strong>{exercise.restSeconds}s</strong>
              <span>Rest</span>
            </div>
          </div>
        ))}
      </div>
      </div>
    </section>
  );
}

export default App;
