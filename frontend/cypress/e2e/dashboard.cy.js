const MOCK_STATS = {
  devices: {
    total: 3,
    by_status: { normal: 1, degraded: 1, fail: 1 },
    by_risk_level: { low: 1, medium: 0, high: 2 },
    active_faults: 1,
  },
  readings: {
    total: 100000,
    latest_timestamp: '2024-01-30T23:38:24.000Z',
    data_age_hours: 25000,
    is_stale: true,
    data_mode: 'historical_demo',
  },
  predictions: { total: 50, average_failure_probability: 0.4659 },
  alerts: { total: 2, active_high: 2, forecast_high: 1, physical_faults: 1 },
};

const MOCK_DEVICES = {
  total: 3,
  page: 1,
  limit: 100,
  total_pages: 1,
  devices: [
    {
      device_id: 'MCH_001',
      name: 'Machine MCH_001',
      status: 'normal',
      last_seen: '2024-01-30T23:38:24.000Z',
      latest_reading: { timestamp: '2024-01-30T23:38:24.000Z', vibration: 6.45, temperature: 89.2, pressure: 78.4 },
      latest_prediction: { failure_probability: 0.942, risk_level: 'high', alert: true, threshold: 0.78, timestamp: '2024-01-30T23:00:00.000Z' },
    },
    {
      device_id: 'MCH_002',
      name: 'Machine MCH_002',
      status: 'fail',
      last_seen: '2024-01-30T23:38:24.000Z',
      latest_reading: { timestamp: '2024-01-30T23:38:24.000Z', vibration: 8.9, temperature: 101.2, pressure: null },
      latest_prediction: { failure_probability: 0.98, risk_level: 'high', alert: true, threshold: 0.78, timestamp: '2024-01-30T23:00:00.000Z' },
    },
    {
      device_id: 'MCH_003',
      name: 'Machine MCH_003',
      status: 'degraded',
      last_seen: '2024-01-30T23:38:24.000Z',
      latest_reading: { timestamp: '2024-01-30T23:38:24.000Z', vibration: 2.1, temperature: 64.5, pressure: 99.4 },
      latest_prediction: { failure_probability: 0.12, risk_level: 'low', alert: false, threshold: 0.78, timestamp: '2024-01-30T23:00:00.000Z' },
    },
  ],
};

const MOCK_HISTORY = {
  device_id: 'MCH_001',
  total: 3,
  readings: [
    { timestamp: '2024-01-30T23:00:00.000Z', vibration: 6.45, temperature: 89.2, pressure: 78.4, status: 'normal' },
    { timestamp: '2024-01-30T22:00:00.000Z', vibration: 5.9, temperature: 86.1, pressure: 81.2, status: 'normal' },
    { timestamp: '2024-01-30T21:00:00.000Z', vibration: 5.2, temperature: 83.0, pressure: 84.5, status: 'normal' },
  ],
};

const MOCK_ALERTS = {
  total: 2,
  page: 1,
  limit: 200,
  total_pages: 1,
  window: { hours: 24, window_mode: 'historical_anchor', window_start: '2024-01-29T23:00:00.000Z', window_end: '2024-01-30T23:00:00.000Z' },
  alerts: [
    {
      _id: 'a1',
      device_id: 'MCH_001',
      type: 'failure_risk_24h',
      alert_category: 'forecast',
      severity: 'high',
      failure_probability: 0.942,
      threshold: 0.78,
      message: 'High 24h failure risk (94.2% >= threshold 78.0%) detected for MCH_001.',
      timestamp: '2024-01-30T23:00:00.000Z',
    },
    {
      _id: 'a2',
      device_id: 'MCH_002',
      type: 'active_fault',
      alert_category: 'physical_fault',
      severity: 'high',
      failure_probability: null,
      threshold: null,
      message: 'Active physical fault reported by telemetry for MCH_002.',
      timestamp: '2024-01-30T22:00:00.000Z',
    },
  ],
};

const MOCK_PREDICTION = {
  cached: true,
  cache_source: 'mongodb',
  prediction: {
    device_id: 'MCH_001',
    failure_probability: 0.942,
    risk_level: 'high',
    alert: true,
    threshold: 0.78,
    uncertainty: { method: 'mc_dropout', n_samples: 30, mean: 0.94, std: 0.034, lower_95: 0.869, upper_95: 0.982 },
    window_end: '2024-01-30T23:00:00.000Z',
    explanation: null,
  },
};

const MOCK_EXPLAIN = {
  cached: false,
  cache_source: 'ml_service',
  prediction: {
    ...MOCK_PREDICTION.prediction,
    explanation: {
      explainer: 'ExpectedGradients-IG (48 steps)',
      base_value: 0.2667,
      reconstructed_probability: 0.935,
      reconstruction_residual: 0.007,
      contributions: [
        { sensor: 'vibration', signed_contribution: 0.41, abs_contribution: 0.41, relative_importance: 61.3, direction: 'increases_risk' },
        { sensor: 'pressure', signed_contribution: 0.19, abs_contribution: 0.19, relative_importance: 28.4, direction: 'increases_risk' },
        { sensor: 'temperature', signed_contribution: 0.0683, abs_contribution: 0.0683, relative_importance: 10.3, direction: 'increases_risk' },
      ],
      main_risk_increasing_sensor: 'vibration',
    },
  },
};

function stubBackend() {
  cy.intercept('GET', '**/api/health', { status: 'ok', mongodb: 'connected', redis: 'connected', ml_service: 'ok' }).as('health');
  cy.intercept('GET', '**/api/dashboard/stats', MOCK_STATS).as('stats');
  cy.intercept('GET', '**/api/devices?*', MOCK_DEVICES).as('devices');
  cy.intercept('GET', '**/api/devices/MCH_001', MOCK_DEVICES.devices[0]).as('dev1');
  cy.intercept('GET', '**/api/devices/MCH_002', MOCK_DEVICES.devices[1]).as('dev2');
  cy.intercept('GET', '**/api/sensors/*/history?*', MOCK_HISTORY).as('history');
  cy.intercept('GET', '**/api/alerts?*', MOCK_ALERTS).as('alerts');
  cy.intercept('GET', '**/api/predict/MCH_001?horizon=24h', MOCK_PREDICTION).as('pred1');
  cy.intercept('GET', '**/api/predict/MCH_001?horizon=24h&explain=true&explain_method=expected_ig', MOCK_EXPLAIN).as('explain1');
  cy.intercept('GET', '**/api/predict/MCH_001?horizon=24h&explain=true&explain_method=gradient_explainer', {
    cached: false,
    cache_source: 'ml_service',
    prediction: {
      ...MOCK_PREDICTION.prediction,
      explanation: {
        ...MOCK_EXPLAIN.prediction.explanation,
        explainer: 'SHAP GradientExplainer (nsamples=200)',
        explanation_method: 'gradient_explainer',
        reconstruction_residual: 0.042,
      },
    },
  }).as('explainGE');
  cy.intercept('GET', '**/api/predict/MCH_002?horizon=24h', {
    cached: false,
    cache_source: 'suppressed_active_fault',
    forecast_suppressed: true,
    suppression_reason: 'active_fault',
    device_status: 'fail',
    message: 'Machine is currently in active FAULT. New-failure 24h forecast is suppressed.',
    prediction: null,
  }).as('pred2');
}

describe('IoTGuard Dashboard E2E Audit', () => {
  beforeEach(() => {
    stubBackend();
  });

  it('shows separated freshness, historical demo banner, and PSI units on Overview', () => {
    cy.visit('/');
    cy.wait(['@stats', '@devices', '@alerts']);
    cy.contains('Historical simulation dataset').should('be.visible');
    cy.contains('Demo Data').should('be.visible');
    cy.contains('PSI').should('be.visible');
    cy.contains('bar').should('not.exist');
    cy.contains('forecast alerts').should('be.visible');
    cy.contains('physical faults').should('be.visible');
    cy.contains('FAULT').should('be.visible');
  });

  it('renders clean unavailable sensor values and suppressed FAULT card on Machines page', () => {
    cy.visit('/devices');
    cy.wait('@devices');
    cy.contains('MCH_002').should('be.visible');
    cy.contains('Active Fault').should('be.visible');
    cy.contains('Suppressed').should('be.visible');
    cy.contains('N/A').should('be.visible');
    cy.contains('PSI').should('be.visible');
  });

  it('shows understandable MC Dropout labels, PSI unit, and on-demand SHAP residual on Device Detail', () => {
    cy.visit('/devices/MCH_001');
    cy.wait(['@dev1', '@history', '@pred1']);
    cy.contains('Estimated uncertainty range').should('be.visible');
    cy.contains('30 stochastic passes').should('be.visible');
    cy.contains('mc_n=30').should('not.exist');
    cy.contains('PSI').should('be.visible');
    cy.contains('Explain with SHAP').click();
    cy.wait('@explain1');
    cy.contains('Additivity residual').should('be.visible');
    cy.contains('+0.0070').should('be.visible');
    cy.contains('span', 'ExpectedGradients-IG').should('be.visible');
    cy.get('select[aria-label="Attribution explanation method"]').select('gradient_explainer');
    cy.contains('button', 'Recompute').click();
    cy.wait('@explainGE');
    cy.contains('span', 'SHAP GradientExplainer (nsamples=200)').should('be.visible');
  });

  it('suppresses forecast gauge and SHAP button for active FAULT machine', () => {
    cy.visit('/devices/MCH_002');
    cy.wait(['@dev2', '@history', '@pred2']);
    cy.contains('Active physical fault').should('be.visible');
    cy.contains('Forecast explanation paused').should('be.visible');
    cy.contains('button', 'Explain with SHAP').should('be.disabled');
  });

  it('supports alert category separation and last-24h filter', () => {
    cy.visit('/alerts');
    cy.wait('@alerts');
    cy.contains('Forecast alert').should('be.visible');
    cy.contains('Physical fault').should('be.visible');
    cy.get('select[aria-label="Filter alerts by time range"]').select('24h');
    cy.wait('@alerts');
    cy.contains('Showing last 24h window').should('be.visible');
    cy.contains('anchored to latest historical telemetry').should('be.visible');
  });

  it('renders Analytics with PSI labels and no horizontal overflow on mobile', () => {
    cy.viewport(390, 844);
    cy.visit('/analytics');
    cy.wait(['@stats', '@devices']);
    cy.contains('Pressure (PSI)').should('be.visible');
    cy.document().then((doc) => {
      expect(doc.documentElement.scrollWidth).to.be.lte(395);
    });
  });
});
