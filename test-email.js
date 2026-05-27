const nodemailer = require('nodemailer');
require('dotenv').config();

async function testEmail() {
    const emailUser = process.env.EMAIL_USER || 'vicup18@gmail.com';
    const emailPass = process.env.EMAIL_PASS;

    console.log('=== EMAIL DIAGNOSTIC TEST ===');
    console.log(`Sender: ${emailUser}`);
    console.log(`Password length: ${emailPass ? emailPass.length : 0} characters`);
    
    if (!emailPass) {
        console.log('❌ ERROR: EMAIL_PASS is empty in your .env file!');
        return;
    }

    // Initialize Transporter
    console.log('\n🔄 Creating Nodemailer Gmail transporter...');
    const transporter = nodemailer.createTransport({
        host: 'smtp.gmail.com',
        port: 587,
        secure: false,
        auth: {
            user: emailUser,
            pass: emailPass
        },
        logger: true, // Log SMTP traffic
        debug: true   // Include debug info in logs
    });

    console.log('🔄 Sending test email to sender...');
    try {
        const info = await transporter.sendMail({
            from: `"Airgo Diagnostics" <${emailUser}>`,
            to: emailUser,
            subject: 'Airgo Email Diagnostic Test',
            html: '<h3>Nodemailer is working successfully!</h3><p>If you received this email, SMTP authentication is fully configured and functional.</p>'
        });
        console.log('\n✅ SUCCESS: Email sent successfully!');
        console.log(`Message ID: ${info.messageId}`);
    } catch (error) {
        console.log('\n❌ FAILED: SMTP Delivery failed!');
        console.log('--- ERROR DETAILS ---');
        console.error(error);
        console.log('---------------------');
        
        console.log('\n💡 Troubleshooting suggestions:');
        if (error.code === 'EAUTH') {
            console.log('1. Verify your App Password is correct and has no spaces.');
            console.log('2. Ensure 2-Step Verification is active on the Google account.');
        } else if (error.code === 'ETIMEDOUT') {
            console.log('1. Outbound port 465/587 might be blocked by your network or hosting provider.');
            console.log('2. Try using custom SMTP (Option 2 in the guide).');
        }
    }
}

testEmail();
