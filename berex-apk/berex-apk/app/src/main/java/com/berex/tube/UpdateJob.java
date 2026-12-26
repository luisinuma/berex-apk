package com.berex.tube;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Revisión periódica de versiones nuevas. */
public class UpdateJob extends JobService {
    @Override public boolean onStartJob(JobParameters job) {
        new Thread(() -> {
            try { Updates.notifyIfNew(this); } finally { jobFinished(job, false); }
        }).start();
        return true;
    }

    @Override public boolean onStopJob(JobParameters job) { return false; }
}
