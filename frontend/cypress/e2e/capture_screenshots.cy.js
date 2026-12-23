describe('Live Populated Dashboard Screenshots', () => {
  it('captures all pages with real local MongoDB + Redis + ML data', () => {
    cy.viewport(1280, 720);

    // 1. Overview
    cy.visit('/');
    cy.contains('Total machines', { timeout: 15000 }).should('be.visible');
    cy.contains('Fleet risk map', { timeout: 15000 }).should('be.visible');
    cy.wait(1500);
    cy.screenshot('01-overview', { capture: 'viewport', overwrite: true });

    // 2. Machines
    cy.visit('/devices');
    cy.contains('MCH_001', { timeout: 15000 }).should('be.visible');
    cy.wait(1000);
    cy.screenshot('02-machines', { capture: 'viewport', overwrite: true });

    // 3. Device Details (non-faulted high-risk machine MCH_044) + real on-demand ExpectedGradients-IG
    cy.visit('/devices/MCH_044');
    cy.contains('MCH_044', { timeout: 15000 }).should('be.visible');
    cy.wait(1000);
    cy.contains('button', /Explain with SHAP|Recompute/).click();
    cy.contains('Additivity residual', { timeout: 30000 }).should('be.visible');
    cy.wait(800);
    cy.screenshot('03-device-detail-shap', { capture: 'viewport', overwrite: true });

    // 4. Device Details (active fault suppression MCH_001)
    cy.visit('/devices/MCH_001');
    cy.contains('Active physical fault', { timeout: 15000 }).should('be.visible');
    cy.wait(800);
    cy.screenshot('04-device-detail-fault', { capture: 'viewport', overwrite: true });

    // 5. Alerts (separated categories + last-24h filter)
    cy.visit('/alerts');
    cy.contains('Forecast alert', { timeout: 15000 }).should('be.visible');
    cy.wait(800);
    cy.screenshot('05-alerts', { capture: 'viewport', overwrite: true });

    // 6. Analytics
    cy.visit('/analytics');
    cy.contains('Highest failure risk', { timeout: 15000 }).should('be.visible');
    cy.contains('Pressure (PSI)', { timeout: 15000 }).should('be.visible');
    cy.wait(1200);
    cy.screenshot('06-analytics', { capture: 'viewport', overwrite: true });
  });
});
