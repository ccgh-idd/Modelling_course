# Deliberately simple SEIR model for the slides "Is this a good model?",
# "Is this STILL a good model?" and the slide on which data are sufficient.
# Fits weekly confirmed cases from the early 2026 Bundibugyo outbreak in DRC
# (23 May to 4 July), then projects four weeks ahead and to the end of 2026. Base R only.
# Run: Rscript ebola-seir-fit.R

# Data: cumulative confirmed cases on Saturdays, from the INSP situation reports as
# transcribed in https://github.com/vsbuffalo/ebola-bdbv-data (data/raw/scan)
dates <- seq(as.Date("2026-05-23"), by = "week", length.out = 7)
cumulative <- c(101, 282, 515, 782, 1003, 1274, 1561)
cases <- diff(cumulative)          # new confirmed cases in each of six weeks

# Fixed assumptions
latent <- 6.3                      # days; incubation period, MacNeil et al. 2010 (Uganda 2007)
generation <- 15.3                 # days; WHO Ebola Response Team (Zaire virus, West Africa)
N <- 37.5e6                        # population of the health zones in the data repository
# Also assumed: every case is confirmed, without delay; constant R0; homogeneous mixing.

quantiles <- function(x) round(quantile(x, c(0.5, 0.025, 0.975)), 2)

# Estimates R0, daily incidence at the start (i0) and overdispersion (k) on a grid with
# flat priors (k on the log scale), then simulates the fitted and the following weeks.
fit_seir <- function(cases, generation, n_ahead) {
  n_fit <- length(cases)
  infectious <- generation - latent  # mean generation time of an SEIR = latent + infectious
  grid <- expand.grid(R0 = seq(0.6, 3, by = 0.02), i0 = seq(8, 60, by = 0.5))
  sigma <- 1 / latent
  gamma <- 1 / infectious

  # Start on the exponential growth path implied by R0: (1 + r/sigma)(1 + r/gamma) = R0
  r <- (-(sigma + gamma) + sqrt((sigma - gamma)^2 + 4 * sigma * gamma * grid$R0)) / 2
  E <- grid$i0 / sigma
  I <- grid$i0 / (r + gamma)
  S <- N - E - I
  dt <- 0.05
  weekly <- matrix(0, nrow(grid), n_fit + n_ahead)
  for (w in seq_len(ncol(weekly))) {
    for (step in seq_len(round(7 / dt))) {
      infections <- grid$R0 * gamma * S * I / N * dt
      onsets <- sigma * E * dt
      S <- S - infections
      E <- E + infections - onsets
      I <- I + onsets - gamma * I * dt
      weekly[, w] <- weekly[, w] + onsets
    }
  }

  k <- exp(seq(log(3), log(1000), length.out = 40))
  loglik <- sapply(k, function(size) {
    rowSums(sapply(seq_len(n_fit), function(w) dnbinom(cases[w], mu = weekly[, w], size = size, log = TRUE)))
  })
  posterior <- exp(loglik - max(loglik))

  set.seed(1)
  draws <- sample(length(posterior), 50000, replace = TRUE, prob = posterior)
  row <- (draws - 1) %% nrow(grid) + 1
  size <- k[(draws - 1) %/% nrow(grid) + 1]
  predicted <- sapply(seq_len(ncol(weekly)), function(w) {
    rnbinom(length(row), mu = weekly[row, w], size = size)
  })
  list(R0 = grid$R0[row], r = r[row], predicted = predicted, n_fit = n_fit,
       at_edge = mean(grid$R0[row] %in% range(grid$R0) | grid$i0[row] %in% range(grid$i0)))
}

# Main fit: all six weeks; 25 weeks ahead reach the week ending 26 December 2026
main <- fit_seir(cases, generation, n_ahead = 25)
cat("R0:", quantiles(main$R0), "\n")
cat("Doubling time at median R0 (days):", round(log(2) / median(main$r), 1), "\n")
print(data.frame(
  week_ending = dates[1] + 7 * seq_len(ncol(main$predicted)),
  observed = c(cases, rep(NA, ncol(main$predicted) - length(cases))),
  t(round(apply(main$predicted, 2, quantile, c(0.5, 0.025, 0.25, 0.75, 0.975)))), check.names = FALSE
))
for (horizon in c(4, 25)) {
  total <- rowSums(main$predicted[, main$n_fit + seq_len(horizon)])
  cat("Projected cases over", horizon, "weeks:", quantiles(total), "\n")
}

# Which data are sufficient? The same case data with other generation times (days).
# The short-term projection barely changes, but R0 and so the eventual size do.
# Eventual size z: share of the population infected if nothing changes, z = 1 - exp(-R0 z)
final_size <- function(R0) {
  if (R0 <= 1) return(0)
  uniroot(function(z) z - 1 + exp(-R0 * z), c(1e-6, 1))$root
}
cat("\ngeneration time | R0 | cases over four weeks | eventual size (%)\n")
for (tg in c(9.6, 15.3, 21)) {
  fit <- fit_seir(cases, tg, n_ahead = 4)
  total <- rowSums(fit$predicted[, fit$n_fit + 1:4])
  size <- sapply(quantile(fit$R0, c(0.5, 0.025, 0.975)), final_size)
  cat(tg, "|", quantiles(fit$R0), "|", round(quantile(total, c(0.5, 0.025, 0.975))), "|", round(100 * size), "\n")
}
