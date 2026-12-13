INSERT INTO settings (key, value)
VALUES ('hold_music_url', 'https://s3.amazonaws.com/com.twilio.sounds.music/BusyStrings.mp3')
ON CONFLICT(key) DO NOTHING;
