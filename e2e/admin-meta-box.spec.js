const { expect } = require('@playwright/test');
const { test, API, createFixture } = require('./helpers');

test.describe('Admin Scanner Fields', () => {
	test('seeded scanner PIN is readable through the PIN route', async ({ admin, request }) => {
		const events = await (await request.get('/wp-json/wp/v2/etn?slug=test-gala')).json();
		expect(events.length).toBeGreaterThan(0);

		// The core route must not carry the PIN; see security.spec.js.
		expect(events[0].meta?._soli_scanner_pin).toBeUndefined();

		const response = await admin.get(`${API}/events/${events[0].id}/pin`);
		expect(response.status()).toBe(200);

		const data = await response.json();
		expect(data.pin).toBe('1234');
		expect(data.scanner_url).toMatch(/\/scanner\/test-gala\/$/);
	});

	test('scanner PIN can be updated and removed through the PIN route', async ({ admin }) => {
		const { event_id: eventId } = await createFixture(admin, {});
		const route = `${API}/events/${eventId}/pin`;

		const update = await admin.post(route, { data: { pin: '567890' } });
		expect(update.status()).toBe(200);
		expect((await (await admin.get(route)).json()).pin).toBe('567890');

		const remove = await admin.post(route, { data: { pin: '' } });
		expect(remove.status()).toBe(200);
		expect((await (await admin.get(route)).json()).pin).toBe('');
	});
});
