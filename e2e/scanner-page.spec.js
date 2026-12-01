const { expect } = require('@playwright/test');
const { test, createFixture } = require('./helpers');

test.describe('Scanner Page', () => {
	test('returns 404 for non-existent event slug', async ({ page }) => {
		const response = await page.goto('/scanner/non-existent-event/');
		expect(response.status()).toBe(404);
	});

	test('shows a notice instead of the scanner for an event without PIN', async ({ page }) => {
		await page.goto('/scanner/test-concert/');

		await expect(page.locator('#scanner-disabled')).toContainText('Test Concert');
		await expect(page.locator('#scanner-disabled')).toContainText('not enabled');
		await expect(page.locator('#scanner-screen')).toHaveCount(0);
	});

	test('shows PIN screen for PIN-protected event', async ({ page }) => {
		await page.goto('/scanner/test-gala/');

		// Should show the PIN screen
		await expect(page.locator('#pin-screen')).toBeVisible({ timeout: 10000 });

		// Should show event title
		await expect(page.locator('#pin-screen h2')).toContainText('Test Gala');

		// PIN submit stays disabled until at least 4 digits are entered
		await expect(page.locator('#pin-submit')).toBeDisabled();
		await page.locator('#pin-input').fill('12x3');
		await expect(page.locator('#pin-input')).toHaveValue('123');
		await expect(page.locator('#pin-submit')).toBeDisabled();
		await page.locator('#pin-input').fill('1235');
		await expect(page.locator('#pin-submit')).toBeEnabled();
	});

	// Wrong PINs go to an event of their own: failures are counted per event,
	// and the seeded gala has to stay unlocked for the other specs.
	test('PIN verification with incorrect PIN shows error', async ({ page, admin }) => {
		const { slug } = await createFixture(admin, { pin: '246810' });
		await page.goto(`/scanner/${slug}/`);

		await expect(page.locator('#pin-screen')).toBeVisible({ timeout: 10000 });

		await page.locator('#pin-input').fill('999999');
		await page.locator('#pin-submit').click();

		// Should show error
		await expect(page.locator('#pin-error')).toBeVisible({ timeout: 5000 });
		await expect(page.locator('#pin-error')).toContainText('Incorrect PIN');
		await expect(page.locator('#pin-input')).toHaveValue('');
	});

	test('PIN verification with correct PIN proceeds to scanner', async ({ page }) => {
		await page.goto('/scanner/test-gala/');

		await expect(page.locator('#pin-screen')).toBeVisible({ timeout: 10000 });

		// The seeded gala keeps a 4-digit PIN, as events created before 6 digits became the default do
		await page.locator('#pin-input').fill('1234');
		await page.locator('#pin-submit').click();

		// Should show scanner screen
		await expect(page.locator('#scanner-screen')).toBeVisible({ timeout: 10000 });
	});

	test('scanner page has correct meta viewport for mobile', async ({ page }) => {
		await page.goto('/scanner/test-gala/');

		const viewport = await page.locator('meta[name="viewport"]').getAttribute('content');
		expect(viewport).toContain('width=device-width');
		expect(viewport).toContain('user-scalable=no');
	});
});

test.describe('REST API', () => {
	test('GET /event-info returns event data', async ({ request }) => {
		// First we need to find the event ID
		const eventsResponse = await request.get('/wp-json/wp/v2/etn?slug=test-concert');
		const events = await eventsResponse.json();
		expect(events.length).toBeGreaterThan(0);

		const eventId = events[0].id;

		const response = await request.get(`/wp-json/soli_ticket_scanner/v1/event-info/${eventId}`);
		expect(response.status()).toBe(200);

		const data = await response.json();
		expect(data.event_title).toBe('Test Concert');
		expect(data.scanner_enabled).toBe(false);
	});

	test('GET /event-info returns 404 for invalid event', async ({ request }) => {
		const response = await request.get('/wp-json/soli_ticket_scanner/v1/event-info/999999');
		expect(response.status()).toBe(404);
	});

	test('POST /verify-pin rejects incorrect PIN', async ({ request, admin }) => {
		const { event_id: eventId } = await createFixture(admin, { pin: '246810' });

		const response = await request.post('/wp-json/soli_ticket_scanner/v1/verify-pin', {
			data: { event_id: eventId, pin: '000000' },
		});
		expect(response.status()).toBe(403);

		const data = await response.json();
		expect(data.valid).toBe(false);
		expect(data.token).toBeUndefined();
	});

	test('POST /verify-pin accepts correct PIN', async ({ request }) => {
		const eventsResponse = await request.get('/wp-json/wp/v2/etn?slug=test-gala');
		const events = await eventsResponse.json();
		const eventId = events[0].id;

		const response = await request.post('/wp-json/soli_ticket_scanner/v1/verify-pin', {
			data: { event_id: eventId, pin: '1234' },
		});
		expect(response.status()).toBe(200);

		const data = await response.json();
		expect(data.valid).toBe(true);
		expect(data.token).toMatch(/^\d+\.[0-9a-f]{64}$/);
	});
});
