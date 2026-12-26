/**
 * The changedetection.io watch list: careers pages of companies without a
 * Greenhouse, Lever or Ashby board (legacy job-hunter
 * `config/cdio_watches.yaml`, 2026-12-26). `adminSyncChangedetection`
 * creates each as a watch tagged `job-hunter`.
 */
export interface CdioWatch {
	/** The company's display name; the watch title. */
	title: string;
	url: string;
}

export const CDIO_TAG = "job-hunter";

export const CDIO_WATCHES: readonly CdioWatch[] = [
	{
		title: "Two Sigma",
		url: "https://careers.twosigma.com/careers/Professionals",
	},
	{
		title: "Jane Street",
		url: "https://www.janestreet.com/join-jane-street/positions/",
	},
	{
		title: "Citadel",
		url: "https://www.citadel.com/careers/open-opportunities/",
	},
	{
		title: "Bloomberg",
		url: "https://careers.bloomberg.com/job/search?q=engineer+london",
	},
	{ title: "Wise", url: "https://wise.jobs/" },
	{ title: "Revolut", url: "https://www.revolut.com/careers" },
	{
		title: "Citadel Securities",
		url: "https://www.citadelsecurities.com/careers/open-opportunities/",
	},
	{
		title: "Hudson River Trading",
		url: "https://www.hudsonrivertrading.com/careers/",
	},
	{ title: "G-Research", url: "https://www.gresearch.com/vacancies/" },
	{ title: "xAI", url: "https://x.ai/careers/open-roles" },
];
