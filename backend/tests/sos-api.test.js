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
    const { _resetSecurityStateForTests, recordSosDispatch } = require('../api/_security.js');

    await t.test('1. OPTIONS returns 200 with explicit trusted CORS headers and rejects untrusted origin', async () => {
        _resetSecurityStateForTests();
        const { req, res } = createReqRes('OPTIONS', {}, { origin: 'https://smartnav-eight.vercel.app' });
        await handler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['access-control-allow-origin'], 'https://smartnav-eight.vercel.app');
        assert.ok(res.headers['access-control-allow-methods'].includes('POST'));

        const bad = createReqRes('OPTIONS', {}, { origin: 'https://untrusted.example.org' });
        await handler(bad.req, bad.res);
        assert.equal(bad.res.statusCode, 403);
        assert.equal(bad.res.headers['access-control-allow-origin'], undefined);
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

    await t.test('7. Prevents accidental duplicate live SOS dispatch within cooldown window', async () => {
        _resetSecurityStateForTests();
        const prevSid = process.env.TWILIO_ACCOUNT_SID;
        const prevToken = process.env.TWILIO_AUTH_TOKEN;
        process.env.TWILIO_ACCOUNT_SID = 'AC_TEST_SID';
        process.env.TWILIO_AUTH_TOKEN = 'TEST_AUTH_TOKEN';

        try {
            recordSosDispatch('+919876543210');
            const { req, res } = createReqRes('POST', {
                contactName: 'Guardian',
                phoneNumber: '+91 98765-43210',
                isTestMode: false
            });
            await handler(req, res);
            assert.equal(res.statusCode, 429);
            assert.equal(res.body.success, false);
            assert.equal(res.body.status, 'duplicate_prevented');
            assert.ok(Number(res.headers['retry-after']) >= 1);
        } finally {
            if (prevSid === undefined) delete process.env.TWILIO_ACCOUNT_SID;
            else process.env.TWILIO_ACCOUNT_SID = prevSid;
            if (prevToken === undefined) delete process.env.TWILIO_AUTH_TOKEN;
            else process.env.TWILIO_AUTH_TOKEN = prevToken;
            _resetSecurityStateForTests();
        }
    });

    await t.test('8. POST with malformed JSON string returns 400 Invalid JSON payload', async () => {
        _resetSecurityStateForTests();
        const { req, res } = createReqRes('POST', '{not-valid-json');
        await handler(req, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.equal(res.body.error, 'Invalid JSON payload.');
    });
});
