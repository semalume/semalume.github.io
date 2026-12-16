import { defineCollection } from 'astro:content'
import { glob } from 'astro/loaders'
import { z } from 'astro/zod'

const news = defineCollection({
  loader: glob({ pattern: '**/[^_]*.md', base: './src/content/news' }),
  schema: z.object({
    title: z.string(),
    description: z.string().optional(),
    author: z.string().default('Semalume'),
    date: z.coerce.date().optional(),
    subjects: z.array(z.string()).optional(),
    draft: z.boolean().default(false),
  }),
})

export const collections = { news }
