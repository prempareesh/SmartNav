const assert = require('node:assert/strict');
const test = require('node:test');

function createReqRes(method = 'POST', body = {}, headers = {}) {
    const req = { method, body, headers };
    const res = {
        statusCode: 200,
        headers: {},
        body: null,
        setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
        status(code) { this.statusCode = code; return this; },
        json(data) { this.body = data; return this; },
        end() { return this; }
    };
    return { req, res };
}

test('Emergency SOS Gateway (/api/sos)', async (t) => {
    const handler = require('../api/sos.js');

    await t.test('1. OPTIONS returns 200 with CORS headers', async () => {
        const { req, res } = createReqRes('OPTIONS');
        await handler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['access-control-allow-origin'], '*');
        assert.ok(res.headers['access-control-allow-methods'].includes('POST'));
    });

    await t.test('2. GET returns 405 Method Not Allowed', async () => {
        const { req, res } = createReqRes('GET');
        await handler(req, res);
        assert.equal(res.statusCode, 405);
        assert.equal(res.body.success, false);
    });

    await t.test('3. POST without phoneNumber returns 400 Bad Request', async () => {
        const { req, res } = createReqRes('POST', { contactName: 'Guardian' });
        await handler(req, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.ok(res.body.error.includes('phoneNumber'));
    });

    await t.test('4. POST with non-E.164 phoneNumber returns 400 Bad Request', async () => {
        const { req, res } = createReqRes('POST', { phoneNumber: '9876543210' });
        await handler(req, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.ok(res.body.error.includes('E.164') || res.body.error.includes('country code'));
    });

    await t.test('5. POST in Test Mode normalizes phone and returns 200 without external dispatch', async () => {
        const { req, res } = createReqRes('POST', {
            contactName: 'Prem Guardian',
            phoneNumber: '+91 98765-43210',
            location: { latitude: 14.4426, longitude: 79.9865, accuracy: 12 },
            isTestMode: true
        });
        await handler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.equal(res.body.status, 'test_mode_success');
        assert.equal(res.body.isTestMode, true);
        assert.equal(res.body.recipient, '+919876543210');
        assert.equal(res.body.hasLocation, true);
    });

    await t.test('6. POST live mode returns 503 when Twilio credentials are unconfigured', async () => {
        const prevSid = process.env.TWILIO_ACCOUNT_SID;
        const prevToken = process.env.TWILIO_AUTH_TOKEN;
        delete process.env.TWILIO_ACCOUNT_SID;
        delete process.env.TWILIO_AUTH_TOKEN;

        try {
            const { req, res } = createReqRes('POST', {
                contactName: 'Guardian',
                phoneNumber: '+919876543210',
                isTestMode: false
            });
            await handler(req, res);
            assert.equal(res.statusCode, 503);
            assert.equal(res.body.success, false);
            assert.equal(res.body.status, 'not_configured');
        } finally {
            if (prevSid !== undefined) process.env.TWILIO_ACCOUNT_SID = prevSid;
            if (prevToken !== undefined) process.env.TWILIO_AUTH_TOKEN = prevToken;
        }
    });
});
