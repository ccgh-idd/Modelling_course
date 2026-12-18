# Simulates the reference Ebola Zaire outbreak (~500 cases) used throughout Outbreak
# response I, II and the practical. Writes the ground truth only: one clean line list
# with exact (continuous) times, calendar dates and the true delays of every case.
# Observation processes (truncation, censoring, under-reporting) belong downstream.
# Also writes ebola-data.js, the same line list for the slide visuals (outbreak-viz.js).
# Run: Rscript "assets/session materials/Outbreak response I/simulate-ebola-outbreak.R"

#* TODO ------------------------------------
# - [ ] verify the two values not taken from epiparameter against their papers:
#       onset-to-report (~5 days, WHO ERT 2014) and k = 0.18 (Althaus 2015)
# - [ ] decide whether transmission should stop at the infector's death or isolation
#       (currently independent of outcome, so a few infections fall after death:
#       read these as funeral transmission)
# - [ ] decide whether age and sex are needed for any visual (not simulated yet)

#* Reference distributions and parameters --------------------------------------
#
# All delays are in days. Gamma(shape, scale) unless stated otherwise.
#
#  Quantity                     Distribution                  Mean   SD    Source
#  ---------------------------  ----------------------------  -----  ----  ------------------------------
#  Incubation period            Gamma(1.58, 6.53)             10.3   8.2   WHO ERT 2015, West Africa (epiparameter)
#  Serial interval (target)     Gamma(2.19, 6.49)             14.2   9.6   WHO ERT 2015, West Africa (epiparameter)
#  Onset to transmission        Gamma, moment-matched         3.9    5.0   derived: SI = onset-to-transmission + incubation
#  Onset to report              Gamma, mean 5, SD 4           5.0    4.0   assumption, close to onset-to-hospitalisation
#                                                                          in WHO ERT 2014 (see TODO)
#  Onset to death               Gamma(1.64, 5.00)             8.2    6.4   WHO ERT 2015, West Africa (epiparameter)
#  Onset to discharge           Gamma(2.88, 5.25)             15.1   8.9   WHO ERT 2015, West Africa (epiparameter)
#  Case fatality risk           Bernoulli(0.70)               -      -     WHO ERT 2014 (~70% among known outcomes)
#  Offspring distribution       Negative binomial(R(t), k)    -      -     k = 0.18, Althaus 2015 (see TODO)
#  Reproduction number R(t)     1.8 until day 80, then falls  -      -     R0 1.7-2.0 in WHO ERT 2014;
#                               linearly to 0.5 by day 110                 the fall stands for the response
#
# How transmission is timed. Ebola is not transmitted before symptom onset, so each
# infection happens at the infector's onset plus an "onset to transmission" delay.
# This delay is not published directly: its mean and variance are chosen so that
# serial interval = onset-to-transmission + incubation of the infectee reproduces the
# published serial interval. The generation interval then follows as
# incubation of the infector + onset-to-transmission (same mean as the serial interval,
# smaller variance), and is reported per case rather than plugged in.
#
# How R(t) is applied. Each case's number of secondary cases is drawn once, from a
# negative binomial with mean R(t) at that case's symptom onset and dispersion k.
#
# Outbreak size. The branching process is run for successive seeds from CONFIG$seed
# and the first outbreak whose final size falls in CONFIG$target_size is kept, so the
# result is reproducible and the seed used is printed.

#* Load packages ---------------------------

library(here) # paths from the repository root
library(epiparameter) # published delay distributions

#* Path ------------------------------------

out_dir <- here::here("assets", "session materials", "Outbreak response I")
out_path <- file.path(out_dir, "ebola-ground-truth-linelist.csv")
js_path <- file.path(out_dir, "ebola-data.js") # the same line list, for the slide visuals

#* Config ----------------------------------

CONFIG <- list(
  seed = 2026, # first seed tried; the seed actually kept is printed
  start_date = as.Date("2026-01-05"), # calendar date of the index infection (day 0)
  target_size = c(450, 550), # accepted final size, cases
  max_cases = 5000, # abort a run past this size: it is not the outbreak we want
  R0 = 1.8, # before the response
  R_control = 0.5, # once the response is fully in place
  t_control_start = 80, # days after the index infection when R starts to fall
  t_control_full = 110, # days after the index infection when R reaches R_control
  k = 0.18, # negative binomial dispersion, Althaus 2015
  cfr = 0.70, # probability of death, WHO ERT 2014
  onset_to_report_mean = 5, # days, assumption (see TODO)
  onset_to_report_sd = 4 # days, assumption (see TODO)
)

#* Reference distributions -----------------

# West Africa pooled estimates from WHO Ebola Response Team (2015), NEJM 372:584
get_ebola_dist <- function(epi_name) {
  suppressMessages(epiparameter::epiparameter_db(
    disease = "Ebola",
    epi_name = epi_name,
    subset = region == "West Africa",
    single_epiparameter = TRUE
  ))
}

incubation <- get_ebola_dist("incubation period")
serial_interval <- get_ebola_dist("serial interval")
onset_to_death <- get_ebola_dist("onset to death")
onset_to_discharge <- get_ebola_dist("onset to discharge")

gamma_mean_sd <- function(p) c(mean = p[["shape"]] * p[["scale"]], sd = sqrt(p[["shape"]]) * p[["scale"]])
gamma_from_mean_sd <- function(mean, sd) c(shape = (mean / sd)^2, scale = sd^2 / mean)

# Onset to transmission, moment-matched: SI = onset-to-transmission + incubation
si_ms <- gamma_mean_sd(get_parameters(serial_interval))
inc_ms <- gamma_mean_sd(get_parameters(incubation))
onset_to_transmission <- gamma_from_mean_sd(
  mean = si_ms[["mean"]] - inc_ms[["mean"]],
  sd = sqrt(si_ms[["sd"]]^2 - inc_ms[["sd"]]^2)
)
onset_to_report <- gamma_from_mean_sd(CONFIG$onset_to_report_mean, CONFIG$onset_to_report_sd)

# One sampler per delay, so the simulation below reads as the natural history
draw <- list(
  incubation = function(n) generate(incubation, n),
  onset_to_transmission = function(n) rgamma(n, onset_to_transmission[["shape"]], scale = onset_to_transmission[["scale"]]),
  onset_to_report = function(n) rgamma(n, onset_to_report[["shape"]], scale = onset_to_report[["scale"]]),
  onset_to_death = function(n) generate(onset_to_death, n),
  onset_to_discharge = function(n) generate(onset_to_discharge, n)
)

# R(t) by days since the index infection: constant, then a linear fall to R_control
R_t <- function(t) {
  frac <- (t - CONFIG$t_control_start) / (CONFIG$t_control_full - CONFIG$t_control_start)
  CONFIG$R0 + (CONFIG$R_control - CONFIG$R0) * pmin(pmax(frac, 0), 1)
}

#* Simulate the outbreak -------------------

# Branching process, one generation at a time. Returns NULL past max_cases.
simulate_outbreak <- function() {
  new_cases <- function(ids, infector_id, generation, infection_time) {
    n <- length(ids)
    onset_time <- infection_time + draw$incubation(n)
    died <- runif(n) < CONFIG$cfr
    data.frame(
      case_id = ids,
      infector_id = infector_id,
      generation = generation,
      infection_time = infection_time,
      onset_time = onset_time,
      report_time = onset_time + draw$onset_to_report(n),
      outcome = ifelse(died, "death", "recovery"),
      outcome_time = onset_time + ifelse(died, draw$onset_to_death(n), draw$onset_to_discharge(n))
    )
  }

  current <- new_cases(1L, NA_integer_, 0L, 0)
  all_cases <- list(current)
  n_total <- 1L

  while (nrow(current) > 0) {
    R_ind <- R_t(current$onset_time)
    n_offspring <- rnbinom(nrow(current), mu = R_ind, size = CONFIG$k)
    n_new <- sum(n_offspring)
    if (n_new == 0) break
    if (n_total + n_new > CONFIG$max_cases) return(NULL)

    infector_onset <- rep(current$onset_time, n_offspring)
    current <- new_cases(
      ids = n_total + seq_len(n_new),
      infector_id = rep(current$case_id, n_offspring),
      generation = current$generation[1] + 1L,
      infection_time = infector_onset + draw$onset_to_transmission(n_new)
    )
    all_cases[[length(all_cases) + 1]] <- current
    n_total <- n_total + n_new
  }
  do.call(rbind, all_cases)
}

# Keep the first seed whose final size is in the target range
seed <- CONFIG$seed
repeat {
  set.seed(seed)
  sim <- simulate_outbreak()
  if (!is.null(sim) && nrow(sim) >= CONFIG$target_size[1] && nrow(sim) <= CONFIG$target_size[2]) break
  seed <- seed + 1
}
message(sprintf("Seed kept: %d (%d seeds tried), final size: %d cases",
                seed, seed - CONFIG$seed + 1, nrow(sim)))

#* Build the ground-truth line list --------

# Number the cases in order of infection, then remap the infector ids to match
sim <- sim[order(sim$infection_time), ]
new_id <- setNames(seq_len(nrow(sim)), sim$case_id)
sim$case_id <- unname(new_id[as.character(sim$case_id)])
sim$infector_id <- unname(new_id[as.character(sim$infector_id)])
rownames(sim) <- NULL

infector <- match(sim$infector_id, sim$case_id)
day_to_date <- function(t) CONFIG$start_date + floor(t)

linelist <- data.frame(
  case_id = sim$case_id,
  infector_id = sim$infector_id,
  generation = sim$generation,
  n_secondary = tabulate(sim$infector_id, nbins = nrow(sim)), # realised offspring
  R_at_onset = round(R_t(sim$onset_time), 3), # mean of this case's offspring distribution
  # calendar dates (day of the event)
  infection_date = day_to_date(sim$infection_time),
  onset_date = day_to_date(sim$onset_time),
  report_date = day_to_date(sim$report_time),
  outcome_date = day_to_date(sim$outcome_time),
  outcome = sim$outcome,
  # exact times, days since the index infection
  infection_time = sim$infection_time,
  onset_time = sim$onset_time,
  report_time = sim$report_time,
  outcome_time = sim$outcome_time,
  # true delays, days, from the exact times
  incubation_period = sim$onset_time - sim$infection_time,
  onset_to_report = sim$report_time - sim$onset_time,
  onset_to_outcome = sim$outcome_time - sim$onset_time,
  generation_interval = sim$infection_time - sim$infection_time[infector],
  serial_interval = sim$onset_time - sim$onset_time[infector]
)

time_cols <- grepl("_time$|_period$|_to_|_interval$", names(linelist))
linelist[time_cols] <- lapply(linelist[time_cols], round, 3)

#* Checks ----------------------------------

stopifnot(
  !anyDuplicated(linelist$case_id),
  all(linelist$infection_time[-1] >= linelist$infection_time[infector[-1]]),
  all(linelist$onset_time > linelist$infection_time),
  all(linelist$report_time > linelist$onset_time),
  all(linelist$outcome_time > linelist$onset_time)
)

# Realised versus input means: the realised values are the truth students estimate
summary_delays <- data.frame(
  delay = c("incubation_period", "serial_interval", "generation_interval", "onset_to_report", "onset_to_outcome"),
  input_mean = c(inc_ms[["mean"]], si_ms[["mean"]], si_ms[["mean"]], CONFIG$onset_to_report_mean, NA)
)
summary_delays$realised_mean <- sapply(summary_delays$delay, function(d) mean(linelist[[d]], na.rm = TRUE))
summary_delays$realised_sd <- sapply(summary_delays$delay, function(d) sd(linelist[[d]], na.rm = TRUE))
print(summary_delays, digits = 3, row.names = FALSE)

n_cases <- nrow(linelist)
pct_died <- mean(linelist$outcome == "death") * 100
offspring_mean <- mean(linelist$n_secondary)
pct_no_secondary <- mean(linelist$n_secondary == 0) * 100
first_onset <- min(linelist$onset_date)
last_onset <- max(linelist$onset_date)
message(sprintf(
  "%d cases, onsets %s to %s; %.1f%% died; mean secondary cases %.2f, %.0f%% caused none",
  n_cases, first_onset, last_onset, pct_died, offspring_mean, pct_no_secondary
))

#* Save ------------------------------------

write.csv(linelist, out_path, row.names = FALSE, na = "")
message("Written: ", out_path)

# Same line list as a script for the slides: a page opened from disk cannot read a CSV,
# but it can load a .js file. Read by outbreak-viz.js as window.EBOLA_DATA.
js_cols <- c("case_id", "infector_id", "generation", "n_secondary", "outcome",
             "infection_time", "onset_time", "report_time", "outcome_time")
js_data <- list(start_date = format(CONFIG$start_date), cases = linelist[js_cols])
writeLines(
  c("// Generated by simulate-ebola-outbreak.R: do not edit by hand.",
    paste0("window.EBOLA_DATA = ", jsonlite::toJSON(js_data, auto_unbox = TRUE, na = "null", digits = NA), ";")),
  js_path
)
message("Written: ", js_path)
