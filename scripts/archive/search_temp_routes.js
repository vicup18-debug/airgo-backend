const fs = require('fs');
const content = fs.readFileSync('c:/Users/USER/Desktop/VIU/Above/My websites/Hotel/hotel-booking-system/backend/routes/booking.js', 'utf8');

const lines = content.split('\n');
lines.forEach((line, index) => {
    if (line.includes("/status")) {
        console.log(`Line ${index + 1}: ${line.trim()}`);
    }
});
