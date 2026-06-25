const fs = require('fs');
const content = fs.readFileSync('c:/Users/USER/Desktop/VIU/Above/My websites/Hotel/hotel-booking-system/airgo-web/app/dashboard/page.tsx', 'utf8');

const lines = content.split('\n');
lines.forEach((line, index) => {
    if (line.includes('handlePaymentSuccess')) {
        console.log(`Line ${index + 1}: ${line.trim()}`);
    }
});
