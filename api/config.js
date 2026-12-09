/**
 * Vercel Serverless Function: /api/config
 * Exposes strictly non-secret public frontend runtime configuration
 * such as the public n8n Emergency SOS webhook URL configured via SOS_WEBHOOK_URL.
 */

const { applyCors } = require('./_security');

const DEFAULT_SOS_WEBHOOK_URL = 'https://preampareesh.app.n8n.cloud/webhook/trigger-sos';

function resolvePublicWebhookUrl(rawUrl) {
    const candidate = String(rawUrl || '').trim();
    if (!candidate) return DEFAULT_SOS_WEBHOOK_URL;
    if (/^https:\/\/[^\s]+$/i.test(candidate) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/[^\s]*$/i.test(candidate)) {
        return candidate;
    }
    return DEFAULT_SOS_WEBHOOK_URL;
}

function deriveTestWebhookUrl(prodUrl, explicitTestUrl) {
    const testCandidate = String(explicitTestUrl || '').trim();
    if (testCandidate && (/^https:\/\/[^\s]+$/i.test(testCandidate) || /^http:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?\/[^\s]*$/i.test(testCandidate))) {
        return testCandidate;
    }
    if (prodUrl.includes('/webhook/')) {
        return prodUrl.replace('/webhook/', '/webhook-test/');
    }
    return prodUrl;
}

module.exports = async function handler(req, res) {
    if (!applyCors(req, res, 'GET, OPTIONS')) {
        return res.status(403).json({
            success: false,
            error: 'Origin not allowed.'
        });
    }

    if (req.method === 'OPTIONS') {
        return res.status(200).end();
    }

    if (req.method !== 'GET') {
        return res.status(405).json({
            success: false,
            error: 'Method Not Allowed. Use GET.'
        });
    }

    const sosWebhookUrl = resolvePublicWebhookUrl(process.env.SOS_WEBHOOK_URL);
    const sosWebhookTestUrl = deriveTestWebhookUrl(sosWebhookUrl, process.env.SOS_WEBHOOK_TEST_URL);

    res.setHeader('Cache-Control', 'no-store, max-age=0');
    return res.status(200).json({
        success: true,
        sosWebhookUrl,
        sosWebhookTestUrl,
        responseMode: 'immediately'
    });
};
