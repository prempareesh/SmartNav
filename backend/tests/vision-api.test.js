const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('fs');
const path = require('path');

// Mock req and res helpers
function createReqRes(method = 'GET', body = {}, headers = {}) {
    const req = {
        method,
        body,
        headers
    };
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

test('Vision API Gateway (/api/vision)', async (t) => {
    // Load handler & security helper
    const handler = require('../api/vision.js');
    const { _resetSecurityStateForTests } = require('../api/_security.js');

    await t.test('1. OPTIONS returns 200 with explicit trusted CORS headers and rejects untrusted origin', async () => {
        _resetSecurityStateForTests();
        const { req, res } = createReqRes('OPTIONS', {}, { origin: 'https://smartnav-eight.vercel.app' });
        await handler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.headers['access-control-allow-origin'], 'https://smartnav-eight.vercel.app');
        assert.ok(res.headers['access-control-allow-methods'].includes('POST'));

        const bad = createReqRes('OPTIONS', {}, { origin: 'https://evil.example.com' });
        await handler(bad.req, bad.res);
        assert.equal(bad.res.statusCode, 403);
        assert.equal(bad.res.headers['access-control-allow-origin'], undefined);
    });

    await t.test('2. GET returns 200 health check status', async () => {
        const { req, res } = createReqRes('GET');
        await handler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.status, 'online');
        assert.equal(res.body.service, 'Argus Vision AI Gateway');
        assert.ok(res.body.primaryModel.includes('nemotron'));
    });

    await t.test('3. Unsupported method PUT returns 405 Method Not Allowed', async () => {
        const { req, res } = createReqRes('PUT');
        await handler(req, res);
        assert.equal(res.statusCode, 405);
        assert.equal(res.body.success, false);
    });

    await t.test('4. POST without image returns 400 Bad Request', async () => {
        const { req, res } = createReqRes('POST', {});
        await handler(req, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.ok(res.body.error.includes('Missing required "image" field'));
    });

    await t.test('5. POST with invalid image format returns 400 Bad Request', async () => {
        const { req, res } = createReqRes('POST', { image: 'not-a-data-url' });
        await handler(req, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.ok(res.body.error.includes('Invalid image format'));
    });

    await t.test('6. POST with valid image queries NVIDIA Vision NIM and returns 200 description', async () => {
        const imgPath = path.join(__dirname, '..', '..', 'frontend', 'assets', 'img', 'live-view-pathway.jpg');
        const imgBase64 = fs.readFileSync(imgPath).toString('base64');
        const dataUrl = `data:image/jpeg;base64,${imgBase64}`;

        const { req, res } = createReqRes('POST', {
            image: dataUrl,
            mode: 'scene'
        });

        await handler(req, res);
        assert.equal(res.statusCode, 200);
        assert.equal(res.body.success, true);
        assert.ok(typeof res.body.description === 'string' && res.body.description.length > 10);
        assert.ok(res.body.model.includes('nemotron'));
    });

    await t.test('7. Rate limiter returns 429 after exceeding per-IP burst threshold', async () => {
        _resetSecurityStateForTests();
        for (let i = 0; i < 25; i++) {
            const { req, res } = createReqRes('POST', {}, { 'x-forwarded-for': '198.51.100.77' });
            await handler(req, res);
            assert.equal(res.statusCode, 400);
        }
        const blocked = createReqRes('POST', {}, { 'x-forwarded-for': '198.51.100.77' });
        await handler(blocked.req, blocked.res);
        assert.equal(blocked.res.statusCode, 429);
        assert.equal(blocked.res.body.success, false);
        assert.ok(Number(blocked.res.headers['retry-after']) >= 1);
        _resetSecurityStateForTests();
    });

    await t.test('8. POST with malformed JSON string returns 400 Invalid JSON body', async () => {
        _resetSecurityStateForTests();
        const { req, res } = createReqRes('POST', '{bad-json');
        await handler(req, res);
        assert.equal(res.statusCode, 400);
        assert.equal(res.body.success, false);
        assert.equal(res.body.error, 'Invalid JSON body.');
    });

    await t.test('9. Consolidated VisionAid frontend entry points and shared assets are valid', () => {
        const rootHtml = fs.readFileSync(path.join(__dirname, '../../frontend/modules/visual-explanation/index.html'), 'utf8');
        const subHtml = fs.readFileSync(path.join(__dirname, '../python/visual-explanation/index.html'), 'utf8');
        const sharedCss = fs.readFileSync(path.join(__dirname, '../../frontend/modules/visual-explanation/vision-aid.css'), 'utf8');
        const sharedJs = fs.readFileSync(path.join(__dirname, '../../frontend/modules/visual-explanation/vision-aid.js'), 'utf8');

        assert.ok(rootHtml.includes('/frontend/modules/visual-explanation/vision-aid.css'));
        assert.ok(rootHtml.includes('/frontend/modules/visual-explanation/vision-aid.js'));
        assert.ok(subHtml.includes('/frontend/modules/visual-explanation/vision-aid.css'));
        assert.ok(subHtml.includes('/frontend/modules/visual-explanation/vision-aid.js'));
        assert.ok(sharedCss.includes('prefers-reduced-motion'));
        assert.ok(sharedJs.includes("localStorage.getItem('argus_language_preference')"));
        assert.ok(sharedJs.includes("fetch('/api/vision'"));
    });
});
