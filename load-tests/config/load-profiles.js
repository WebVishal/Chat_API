export function buildProfileConfig(env) {
  const profile = (env.TEST_PROFILE || 'smoke').toLowerCase();
  const baseUrl = (env.BASE_URL || 'http://localhost:5000').replace(/\/+$/, '');
  const messageIntervalSec = Number(env.MESSAGE_INTERVAL || 5);
  const messageSize = (env.MESSAGE_SIZE || 'mixed').toLowerCase();
  const abortOnFail = env.ABORT_ON_THRESHOLD === 'true';
  const centralWorkersPerUser = Math.max(1, Number(env.CENTRAL_WORKERS_PER_USER || 3));

  const customTargetUsers = env.TARGET_USERS ? Number(env.TARGET_USERS) : null;
  const customDuration = env.TEST_DURATION || null;
  const customRampUp = env.RAMP_UP_DURATION || null;

  const definitions = {
    smoke: {
      name: 'smoke',
      description: 'Profile A: Smoke Test (5 users, 1m)',
      regularStages: [
        { duration: customRampUp || '10s', target: 3 },
        { duration: customDuration || '40s', target: 3 },
        { duration: '10s', target: 0 },
      ],
      centralVusPerUser: 1,
      centralDuration: customDuration || '50s',
    },
    normal: {
      name: 'normal',
      description: 'Profile B: Normal Load (50 users, 3m)',
      regularStages: [
        { duration: customRampUp || '30s', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 47 },
        { duration: customDuration || '2m', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 47 },
        { duration: '30s', target: 0 },
      ],
      centralVusPerUser: Math.min(3, centralWorkersPerUser),
      centralDuration: customDuration || '2m30s',
    },
    medium: {
      name: 'medium',
      description: 'Profile C: Medium Load (100 users, 5m)',
      regularStages: [
        { duration: customRampUp || '45s', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 97 },
        { duration: customDuration || '3m30s', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 97 },
        { duration: '45s', target: 0 },
      ],
      centralVusPerUser: centralWorkersPerUser,
      centralDuration: customDuration || '4m15s',
    },
    target: {
      name: 'target',
      description: 'Profile D: Target Load (300 users: 297 regular + 3 central, 10m)',
      regularStages: [
        { duration: customRampUp || '1m30s', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 297 },
        { duration: customDuration || '7m30s', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 297 },
        { duration: '1m', target: 0 },
      ],
      centralVusPerUser: Math.max(3, centralWorkersPerUser),
      centralDuration: customDuration || '9m',
    },
    heavy: {
      name: 'heavy',
      description: 'Profile E: Heavy Load (500 users, 5m)',
      regularStages: [
        { duration: customRampUp || '1m', target: customTargetUsers ? Math.max(1, customTargetUsers - 9) : 491 },
        { duration: customDuration || '3m', target: customTargetUsers ? Math.max(1, customTargetUsers - 9) : 491 },
        { duration: '1m', target: 0 },
      ],
      centralVusPerUser: Math.max(3, centralWorkersPerUser),
      centralDuration: customDuration || '4m',
    },
    stress: {
      name: 'stress',
      description: 'Profile F: Stress Test (300 -> 400 -> 500 -> 700 -> 1000)',
      regularStages: [
        { duration: '1m', target: 291 },
        { duration: '2m', target: 391 },
        { duration: '2m', target: 491 },
        { duration: '2m', target: 691 },
        { duration: '2m', target: 991 },
        { duration: '1m', target: 0 },
      ],
      centralVusPerUser: Math.max(3, centralWorkersPerUser),
      centralDuration: '9m',
    },
    endurance: {
      name: 'endurance',
      description: 'Profile G: Endurance Test (300 users, 30m-60m)',
      regularStages: [
        { duration: customRampUp || '2m', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 297 },
        { duration: customDuration || '30m', target: customTargetUsers ? Math.max(1, customTargetUsers - 3) : 297 },
        { duration: '2m', target: 0 },
      ],
      centralVusPerUser: Math.max(3, centralWorkersPerUser),
      centralDuration: customDuration || '32m',
    },
  };

  const selected = definitions[profile] || definitions.smoke;

  const thresholds = {
    http_req_duration: [
      { threshold: 'p(95)<1000', abortOnFail: false },
      ...(abortOnFail || selected.name === 'stress'
        ? [{ threshold: 'p(95)<5000', abortOnFail: true, delayAbortEval: '30s' }]
        : []),
    ],
    http_req_failed: [
      { threshold: 'rate<0.01', abortOnFail: false },
      ...(abortOnFail || selected.name === 'stress'
        ? [{ threshold: 'rate<0.15', abortOnFail: true, delayAbortEval: '30s' }]
        : []),
    ],
    api_message_send_ms: ['p(95)<1000'],
    api_messages_get_ms: ['p(95)<1000'],
    api_message_read_ms: ['p(95)<1000'],
    api_lastseen_ms: ['p(95)<1000'],
    api_user_chats_ms: ['p(95)<1000'],
  };

  return {
    ...selected,
    baseUrl,
    messageIntervalSec,
    messageSize,
    runId: env.TEST_RUN_ID || `run-${Date.now()}`,
    scenarios: {
      regular_users: {
        executor: 'ramping-vus',
        startVUs: 0,
        stages: selected.regularStages,
        gracefulRampDown: '15s',
        exec: 'regularUserScenario',
      },
      central_user_1: {
        executor: 'constant-vus',
        vus: selected.centralVusPerUser,
        duration: selected.centralDuration,
        exec: 'centralUser1Scenario',
      },
      central_user_2: {
        executor: 'constant-vus',
        vus: selected.centralVusPerUser,
        duration: selected.centralDuration,
        exec: 'centralUser2Scenario',
      },
      central_user_3: {
        executor: 'constant-vus',
        vus: selected.centralVusPerUser,
        duration: selected.centralDuration,
        exec: 'centralUser3Scenario',
      },
    },
    thresholds,
  };
}
