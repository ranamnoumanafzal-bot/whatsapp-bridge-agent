const { Client, LocalAuth } = require('whatsapp-web.js');
const qrcodeTerminal = require('qrcode-terminal');
const QRCode = require('qrcode');
const axios = require('axios');

const BACKEND_URL = 'http://localhost:8000';

// 1. Initialize the WhatsApp Client
const client = new Client({
    authStrategy: new LocalAuth(),
    puppeteer: {
        handleSIGINT: false,
        args: ['--no-sandbox', '--disable-setuid-sandbox']
    }
});

// Update status immediately on start
updateBackendStatus('initializing');

async function updateBackendStatus(status, extra = {}) {
    try {
        await axios.post(`${BACKEND_URL}/internal/update-status`, { status, ...extra });
    } catch (err) {
        console.error('Backend status update failed:', err.message);
    }
}

// 2. Generate QR Code
client.on('qr', async (qr) => {
    console.log('SCAN THIS QR CODE WITH YOUR WHATSAPP:');
    qrcodeTerminal.generate(qr, { small: true });

    // Generate base64 image for the dashboard
    try {
        const qrBase64 = await QRCode.toDataURL(qr);
        await axios.post(`${BACKEND_URL}/internal/update-qr`, { qr: qrBase64.split(',')[1] });
        await updateBackendStatus('pending');
    } catch (err) {
        console.error('Failed to send QR to backend:', err.message);
    }
});

let ADMIN_FORWARD_NUMBER = '923395223313@c.us';

async function syncConfig() {
    try {
        const response = await axios.get(`${BACKEND_URL}/config/current`);
        ADMIN_FORWARD_NUMBER = response.data.teacher_number;
        console.log(`\n⚙️ Config Synced: Forwarding to [${ADMIN_FORWARD_NUMBER}]`);
    } catch (err) {
        console.error('Config sync failed:', err.message);
    }
}

// 3. Ready notification
client.on('ready', () => {
    console.log('\n🚀 SYSTEM ONLINE - STRICT ROUTING MODE');
    updateBackendStatus('connected');
    syncConfig();
});

// Periodic sync every 60 seconds
setInterval(syncConfig, 60000);

// Check for Reset Requests from Dashboard
setInterval(async () => {
    try {
        const res = await axios.get(`${BACKEND_URL}/internal/sync`);
        if (res.data.reset_requested) {
            console.log('\n🔄 RESET REQUESTED FROM DASHBOARD...');
            await axios.post(`${BACKEND_URL}/internal/confirm-reset`);
            await client.logout();
            await client.destroy();
            console.log('✅ Session cleared. Please restart this terminal command (node index.js) to scan new QR.');
            process.exit(0);
        }
    } catch (err) {
        // Silent fail for sync
    }
}, 5000);

client.on('disconnected', () => {
    console.log('\n❌ SYSTEM OFFLINE');
    updateBackendStatus('disconnected');
});

// MAIN HANDLER
client.on('message_create', async (msg) => {
    if (msg.from === 'status@broadcast') return;

    // Determine the actual chat ID (the 'source')
    // In groups, msg.from is the group ID. In personal chats, it depends on who sent it.
    const chatId = msg.to.includes('@g.us') && msg.fromMe ? msg.to : msg.from;

    const sender = msg.author || msg.from;

    // IMPORTANT: Avoid loops. If this message is in the Teacher's chat, don't process it for forwarding.
    if (chatId === ADMIN_FORWARD_NUMBER) return;

    console.log(`\n[EVENT] Message in ${chatId} from ${sender}`);

    try {
        const response = await axios.post(`${BACKEND_URL}/incoming-message`, {
            source: chatId,
            sender: sender,
            text: msg.body || "[Media Content]"
        });

        const agent = response.data.agent_output;
        if (!agent || agent.action === 'IGNORE') return;

        console.log(`   Decision: [${agent.label}] -> Action: [${agent.action}]`);

        if (agent.action === 'FORWARD') {
            // Check if we are already in the teacher's chat to prevent loops
            if (chatId !== ADMIN_FORWARD_NUMBER) {
                console.log(`   🚀 FORWARDING message to Teacher...`);
                await msg.forward(ADMIN_FORWARD_NUMBER);
            }
        } else if (agent.action === 'REPLY') {
            await msg.reply(`🤖 *AI Assistant:* ${agent.reasoning}`);
        }

    } catch (error) {
        console.log('   ℹ️  AI Log: ' + error.message);
    }
});

client.initialize();
