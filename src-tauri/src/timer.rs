use serde::{Deserialize, Serialize};
use std::time::{Duration, Instant};

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Phase {
    Working,
    Paused,


    Observing,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HoldReason {
    Lock,
    Sleep,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimerStatus {
    pub phase: Phase,
    pub paused: bool,
    pub held: bool,
    pub work_elapsed_secs: u64,
    pub work_remaining_secs: u64,
    pub observation_remaining_secs: u64,
    pub pause_auto_resume_remaining_secs: u64,
}

const PAUSE_AUTO_RESUME: Duration = Duration::from_secs(2 * 60 * 60);

pub struct TimerState {
    pub phase: Phase,
    pub work_minutes: u32,
    pub observation_seconds: u32,
    pub work_elapsed: Duration,
    pub segment_started: Option<Instant>,
    pub observation_started: Option<Instant>,
    pub observation_banked: Duration,
    pub last_activity: Option<Instant>,
    /// 当前 Reminder 尚未记账（成功或未完成）。
    pub reminder_active: bool,
    pub delay_accumulated: Duration,
    pub delay_running_since: Option<Instant>,
    /// SessionLock 解除后是否应继续累计 WorkSession（手动暂停优先）。
    pub resume_work_on_unlock: bool,
    pub hold_lock: bool,
    pub hold_sleep: bool,
    /// 手动暂停开始时刻；满 2 小时后自动继续。锁屏/睡眠不走这条路径。
    paused_at: Option<Instant>,
}

impl TimerState {
    pub fn new(work_minutes: u32, observation_seconds: u32) -> Self {
        Self {
            phase: Phase::Working,
            work_minutes,
            observation_seconds,
            work_elapsed: Duration::ZERO,
            segment_started: Some(Instant::now()),
            observation_started: None,
            observation_banked: Duration::ZERO,
            last_activity: None,
            reminder_active: false,
            delay_accumulated: Duration::ZERO,
            delay_running_since: None,
            resume_work_on_unlock: false,
            hold_lock: false,
            hold_sleep: false,
            paused_at: None,
        }
    }

    pub fn session_held(&self) -> bool {
        self.hold_lock || self.hold_sleep
    }

    fn in_reminder(&self) -> bool {
        self.phase == Phase::Observing
    }

    fn clear_delay_clocks(&mut self) {
        self.delay_accumulated = Duration::ZERO;
        self.delay_running_since = None;
    }

    fn freeze_delay(&mut self) {
        if let Some(start) = self.delay_running_since.take() {
            self.delay_accumulated += start.elapsed();
        }
    }

    fn freeze_observation(&mut self) {
        if let Some(start) = self.observation_started.take() {
            self.observation_banked += start.elapsed();
        }
    }

    fn current_observation(&self) -> Duration {
        let mut total = self.observation_banked;
        if let Some(start) = self.observation_started {
            total += start.elapsed();
        }
        total
    }

    pub fn current_rest_delay(&self) -> Duration {
        let mut total = self.delay_accumulated;
        if let Some(start) = self.delay_running_since {
            total += start.elapsed();
        }
        total
    }

    /// 进入或离开 SessionLock。若保持状态发生变化，返回现在是否处于暂停。
    pub fn set_hold(&mut self, reason: HoldReason, active: bool) -> Option<bool> {
        let was = self.session_held();
        match reason {
            HoldReason::Lock => self.hold_lock = active,
            HoldReason::Sleep => self.hold_sleep = active,
        }
        let now_held = self.session_held();
        if !was && now_held {
            self.freeze_for_hold();
            return Some(true);
        }
        if was && !now_held {
            self.thaw_after_hold();
            return Some(false);
        }
        None
    }

    fn freeze_for_hold(&mut self) {
        if self.phase == Phase::Working {
            self.flush_work();
            self.segment_started = None;
            self.resume_work_on_unlock = true;
        } else if self.phase == Phase::Paused {
            self.resume_work_on_unlock = false;
        }
        self.freeze_delay();
        self.freeze_observation();
    }

    fn thaw_after_hold(&mut self) {
        let now = Instant::now();
        if self.resume_work_on_unlock && self.phase == Phase::Working {
            self.segment_started = Some(now);
            self.resume_work_on_unlock = false;
        }
        // 观察期本身是休息；Activity 打断后才把未完成休息计入拖延
        if self.phase == Phase::Observing {
            self.observation_started = Some(now);
        }
    }

    /// 观察达标后记账本次 RestDelay。已记账则返回 None。
    pub fn claim_success_delay(&mut self) -> Option<u64> {
        if !self.reminder_active || self.phase != Phase::Observing {
            return None;
        }
        self.reminder_active = false;
        let secs = self.current_rest_delay().as_secs();
        self.clear_delay_clocks();
        Some(secs)
    }

    /// 「知道了」等未完成路径。已记账则返回 None；否则返回本次已累计拖延秒数。
    pub fn claim_incomplete(&mut self) -> Option<u64> {
        if !self.reminder_active || !self.in_reminder() {
            return None;
        }
        self.reminder_active = false;
        let secs = self.current_rest_delay().as_secs();
        self.clear_delay_clocks();
        Some(secs)
    }

    pub fn apply_config(&mut self, work_minutes: u32, observation_seconds: u32) {
        self.work_minutes = work_minutes;
        self.observation_seconds = observation_seconds;
    }

    fn flush_work(&mut self) {
        if self.phase == Phase::Working {
            if let Some(start) = self.segment_started.take() {
                self.work_elapsed += start.elapsed();
            }
        }
    }

    fn pause_auto_resume_remaining(&self) -> Duration {
        let Some(start) = self.paused_at else {
            return Duration::ZERO;
        };
        PAUSE_AUTO_RESUME.saturating_sub(start.elapsed())
    }

    fn enter_paused(&mut self) {
        self.phase = Phase::Paused;
        self.segment_started = None;
        self.resume_work_on_unlock = false;
        self.paused_at = Some(Instant::now());
    }

    pub fn pause(&mut self) {
        if self.phase == Phase::Working {
            self.flush_work();
            self.enter_paused();
        }
    }

    pub fn resume(&mut self) {
        if self.phase == Phase::Paused {
            self.phase = Phase::Working;
            self.paused_at = None;
            if self.session_held() {
                self.segment_started = None;
                self.resume_work_on_unlock = true;
            } else {
                self.segment_started = Some(Instant::now());
                self.resume_work_on_unlock = false;
            }
        }
    }

    pub fn dismiss_to_working(&mut self, was_paused: bool) {
        self.observation_started = None;
        self.observation_banked = Duration::ZERO;
        self.last_activity = None;
        self.reminder_active = false;
        self.clear_delay_clocks();
        self.work_elapsed = Duration::ZERO;
        if was_paused {
            self.enter_paused();
        } else {
            self.phase = Phase::Working;
            self.paused_at = None;
            if self.session_held() {
                self.segment_started = None;
                self.resume_work_on_unlock = true;
            } else {
                self.segment_started = Some(Instant::now());
                self.resume_work_on_unlock = false;
            }
        }
    }

    /// 到点后立刻进入观察期：景致持续到连续无键鼠达标或手动结束。
    pub fn start_reminder(&mut self) {
        self.flush_work();
        self.segment_started = None;
        self.resume_work_on_unlock = false;
        self.paused_at = None;
        self.reminder_active = true;
        self.delay_accumulated = Duration::ZERO;
        self.delay_running_since = None;
        self.phase = Phase::Observing;
        self.observation_banked = Duration::ZERO;
        self.observation_started = if self.session_held() {
            None
        } else {
            Some(Instant::now())
        };
        self.last_activity = None;
    }

    /// 观察期内有键鼠：已过去的休息作废并计入拖延，连续空闲重新计算。锁屏时忽略。
    pub fn note_activity(&mut self) {
        if self.phase != Phase::Observing || self.session_held() {
            return;
        }
        self.delay_accumulated += self.current_observation();
        self.observation_banked = Duration::ZERO;
        self.observation_started = Some(Instant::now());
        self.last_activity = Some(Instant::now());
    }

    pub fn work_deadline(&self) -> Duration {
        Duration::from_secs(self.work_minutes as u64 * 60)
    }

    pub fn current_work_elapsed(&self) -> Duration {
        let mut total = self.work_elapsed;
        if self.phase == Phase::Working {
            if let Some(start) = self.segment_started {
                total += start.elapsed();
            }
        }
        total
    }

    pub fn tick(&mut self) -> Option<PhaseTransition> {
        if self.phase == Phase::Paused {
            if self.paused_at.is_none() {
                self.paused_at = Some(Instant::now());
            }
            if self.pause_auto_resume_remaining() == Duration::ZERO {
                self.resume();
            }
        }
        if self.session_held() {
            return None;
        }
        match self.phase {
            Phase::Working => {
                if self.current_work_elapsed() >= self.work_deadline() {
                    return Some(PhaseTransition::EnterReminding);
                }
            }
            Phase::Observing => {
                // 只有连续 observation_seconds 无键鼠才算休息成功；有活动只重置计时，不结束景致
                if self.current_observation()
                    >= Duration::from_secs(self.observation_seconds as u64)
                {
                    self.freeze_observation();
                    return Some(PhaseTransition::EnterRestSuccess);
                }
            }
            Phase::Paused => {}
        }
        None
    }

    pub fn status(&self) -> TimerStatus {
        let elapsed = self.current_work_elapsed();
        let remaining = self.work_deadline().saturating_sub(elapsed);
        let observation_remaining = if self.phase == Phase::Observing {
            Duration::from_secs(self.observation_seconds as u64)
                .saturating_sub(self.current_observation())
        } else {
            Duration::ZERO
        };
        TimerStatus {
            phase: self.phase,
            paused: self.phase == Phase::Paused,
            held: self.session_held(),
            work_elapsed_secs: elapsed.as_secs(),
            work_remaining_secs: remaining.as_secs(),
            observation_remaining_secs: observation_remaining.as_secs(),
            pause_auto_resume_remaining_secs: if self.phase == Phase::Paused {
                self.pause_auto_resume_remaining().as_secs()
            } else {
                0
            },
        }
    }
}

#[derive(Debug, Clone, Copy)]
pub enum PhaseTransition {
    EnterReminding,
    EnterRestSuccess,
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    use std::time::Duration;

    #[test]
    fn working_deadline_triggers_reminding() {
        let mut t = TimerState::new(1, 30, "default".into());
        t.work_elapsed = Duration::from_secs(60);
        t.segment_started = None;
        t.phase = Phase::Working;
        assert!(matches!(t.tick(), Some(PhaseTransition::EnterReminding)));
    }

    #[test]
    fn reminding_advances_to_observing_after_grace() {
        let mut t = TimerState::new(20, 30, "default".into());
        t.start_reminding();
        assert!(t.tick().is_none());
        thread::sleep(Duration::from_millis(2100));
        assert!(matches!(t.tick(), Some(PhaseTransition::EnterObserving)));
    }

    #[test]
    fn observing_idle_triggers_happy_exit() {
        let mut t = TimerState::new(20, 1, "default".into());
        t.start_reminding();
        t.enter_observing();
        thread::sleep(Duration::from_millis(1100));
        assert!(matches!(t.tick(), Some(PhaseTransition::EnterHappyExit)));
    }
}
