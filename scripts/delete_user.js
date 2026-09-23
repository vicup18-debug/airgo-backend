const mongoose = require('mongoose');
const User = require('../models/user'); // Adjust if model path is different

mongoose.connect(process.env.MONGO_URI || 'mongodb://localhost:27017/airgo-db')
.then(async () => {
  console.log('Connected to MongoDB');
  const user = await User.findOne({ email: /amgboji/i });
  console.log('Found user:', user);
  if (user) {
      const result = await User.deleteOne({ _id: user._id });
      console.log('Deletion result:', result);
  }
  process.exit(0);
})
.catch(err => {
  console.error('Error connecting to MongoDB:', err);
  process.exit(1);
});
